import type pg from 'pg';
import type { ClientConfig } from '../config/schema.js';
import {
  handleCustomerMessage,
  type CustomerInput,
  type CustomerReply,
} from '../conversation/index.js';
import { enqueueReply, type QueuedReply } from '../conversation/support.js';
import { withTransaction } from '../db/pool.js';
import { t } from '../i18n/index.js';
import { TransportFailure, type WhatsAppTransport } from './whatsapp.js';

interface InboundRow {
  id: string;
  wa_message_id: string;
  user_id: string;
  received_at: Date;
  payload: CustomerInput | null;
  phone: string | null;
  role: string;
  blocked: boolean;
  language: string | null;
}

async function adminReply(db: pg.PoolClient, config: ClientConfig, row: InboundRow): Promise<void> {
  if (row.blocked || !['owner', 'manager'].includes(row.role) || row.payload?.type !== 'text')
    return;
  const language =
    config.languages.enabled.find((item) => item === row.language) ?? config.languages.default;
  const match = /^(reply|done)\s+(\+?[1-9]\d{7,14})(?:\s+([\s\S]+))?$/i.exec(
    row.payload.text.trim(),
  );
  if (!match) return;
  const [, rawAction, rawPhone, message] = match;
  if (!rawPhone) return;
  const action = rawAction?.toLowerCase();
  if (action === 'reply' && !message) return;
  const phone = rawPhone.startsWith('+') ? rawPhone : `+${rawPhone}`;
  const {
    rows: [target],
  } = await db.query<{ id: string; can_reply: boolean }>(
    `SELECT u.id, EXISTS (
       SELECT 1 FROM inbound_messages i WHERE i.user_id = u.id AND i.received_at > now() - interval '24 hours'
     ) AS can_reply
     FROM users u JOIN conversations c ON c.user_id = u.id
     WHERE u.phone = $1 AND u.role = 'customer' AND NOT u.blocked AND c.handoff_until > now()
     FOR UPDATE OF u`,
    [phone],
  );
  let reply = t(language, 'handoff.notActive');
  if (target && action === 'done') {
    await db.query(
      'UPDATE conversations SET handoff_until = NULL, updated_at = now() WHERE user_id = $1',
      [target.id],
    );
    reply = t(language, 'handoff.done');
  } else if (target && message) {
    if (target.can_reply) {
      await enqueueReply(
        db,
        target.id,
        `relay:${row.wa_message_id}`,
        {
          reply: { type: 'text', text: message },
          essential: true,
        },
        Number(target.id),
      );
      reply = t(language, 'handoff.sent');
    } else {
      reply = t(language, 'handoff.windowClosed', { phone });
    }
  }
  await enqueueReply(
    db,
    row.user_id,
    `reply:${row.wa_message_id}:admin`,
    {
      reply: { type: 'text', text: reply },
      essential: true,
    },
    target ? Number(target.id) : undefined,
  );
  await db.query('UPDATE inbound_messages SET payload = NULL WHERE id = $1', [row.id]);
}

type Work = { phone: string; finalReplies: CustomerReply[] } | true | null;

async function handleOne(pool: pg.Pool, config: ClientConfig): Promise<Work> {
  return withTransaction(pool, async (db) => {
    const {
      rows: [row],
    } = await db.query<InboundRow>(
      `SELECT i.id, i.wa_message_id, i.user_id, i.received_at, i.payload, u.phone, u.role, u.blocked, u.language
       FROM inbound_messages i JOIN users u ON u.id = i.user_id
       WHERE i.processed_at IS NULL AND i.next_attempt_at <= now() AND NOT EXISTS (
         SELECT 1 FROM inbound_messages earlier WHERE earlier.user_id = i.user_id
           AND earlier.id < i.id AND earlier.processed_at IS NULL
       )
       ORDER BY i.id LIMIT 1 FOR UPDATE OF i SKIP LOCKED`,
    );
    if (!row) return null;

    await db.query('SAVEPOINT inbound_turn');
    try {
      let result: Work = true;
      if (row.phone && row.payload) {
        if (row.role === 'customer') {
          const replies = await handleCustomerMessage(
            db,
            config,
            row.phone,
            row.payload,
            new Date(),
            row.wa_message_id,
          );
          const {
            rows: [recipient],
          } = await db.query<{ phone: string | null }>('SELECT phone FROM users WHERE id = $1', [
            row.user_id,
          ]);
          if (recipient?.phone) {
            for (const [index, reply] of replies.entries()) {
              await enqueueReply(db, row.user_id, `reply:${row.wa_message_id}:${index}`, {
                reply,
                essential: true,
              });
            }
          } else if (Date.now() - row.received_at.getTime() < 24 * 60 * 60_000) {
            // The erasure acknowledgement uses the number in memory after commit.
            result = { phone: row.phone, finalReplies: replies };
          }
        } else {
          await adminReply(db, config, row);
        }
      }
      await db.query(
        'UPDATE inbound_messages SET processed_at = COALESCE(processed_at, now()) WHERE id = $1',
        [row.id],
      );
      return result;
    } catch {
      await db.query('ROLLBACK TO SAVEPOINT inbound_turn');
      await db.query(
        `UPDATE inbound_messages SET attempts = attempts + 1,
           processed_at = CASE WHEN attempts >= 3 THEN now() ELSE NULL END,
           next_attempt_at = now() + make_interval(secs => (attempts + 1) * 5)
         WHERE id = $1`,
        [row.id],
      );
      return true;
    }
  });
}

export async function processPendingMessages(
  pool: pg.Pool,
  config: ClientConfig,
  transport: WhatsAppTransport,
): Promise<number> {
  let count = 0;
  for (; count < 20; count++) {
    const result = await handleOne(pool, config);
    if (!result) break;
    if (result !== true) {
      for (const reply of result.finalReplies) {
        await transport.send(result.phone, reply).catch(() => undefined);
      }
    }
  }
  return count;
}

interface OutboundRow {
  id: string;
  phone: string | null;
  blocked: boolean;
  opted_out: boolean;
  attempts: number;
  payload: QueuedReply | null;
  session_open: boolean;
}

async function sendOne(pool: pg.Pool, transport: WhatsAppTransport): Promise<boolean> {
  return withTransaction(pool, async (db) => {
    const {
      rows: [row],
    } = await db.query<OutboundRow>(
      `SELECT o.id, o.attempts, o.payload, u.phone, u.blocked, u.opted_out_at IS NOT NULL AS opted_out,
         EXISTS (SELECT 1 FROM inbound_messages i WHERE i.user_id = u.id
           AND i.received_at > now() - interval '24 hours') AS session_open
       FROM outbound_messages o JOIN users u ON u.id = o.user_id
       WHERE o.status = 'queued' AND o.next_attempt_at <= now() AND NOT EXISTS (
         SELECT 1 FROM outbound_messages earlier WHERE earlier.user_id = o.user_id
           AND earlier.id < o.id AND earlier.status = 'queued'
       )
       ORDER BY o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED`,
    );
    if (!row) return false;
    const send = row.session_open
      ? row.payload?.reply
      : row.payload?.fallback
        ? { type: 'template' as const, template: row.payload.fallback }
        : undefined;
    if (!row.phone || !send || row.blocked || (row.opted_out && !row.payload?.essential)) {
      await db.query(
        "UPDATE outbound_messages SET status = 'dead', last_error = 'delivery suppressed', updated_at = now() WHERE id = $1",
        [row.id],
      );
      return true;
    }
    let providerId: string;
    try {
      providerId = await transport.send(row.phone, send);
    } catch (error) {
      const delay = [60, 180, 360][row.attempts];
      const retry =
        delay !== undefined && (!(error instanceof TransportFailure) || error.retryable);
      const reason = error instanceof TransportFailure ? error.message : 'WhatsApp transport error';
      await db.query(
        `UPDATE outbound_messages SET status = $2, attempts = attempts + 1, last_error = $3,
           next_attempt_at = now() + make_interval(secs => $4), updated_at = now() WHERE id = $1`,
        [row.id, retry ? 'queued' : 'dead', reason, delay ?? 0],
      );
      return true;
    }
    await db.query(
      `UPDATE outbound_messages SET status = 'sent', wa_message_id = $2, sent_at = now(),
         attempts = attempts + 1, last_error = NULL, updated_at = now() WHERE id = $1`,
      [row.id, providerId],
    );
    return true;
  });
}

export async function sendDueReplies(pool: pg.Pool, transport: WhatsAppTransport): Promise<number> {
  let count = 0;
  while (count < 20 && (await sendOne(pool, transport))) count++;
  return count;
}
