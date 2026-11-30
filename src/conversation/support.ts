import type pg from 'pg';
import { ACTIVE_STATUSES, type Booking } from '../booking/index.js';
import type { Language } from '../config/schema.js';
import { t } from '../i18n/index.js';
import type { Flow } from './booking-flow.js';
import type { CustomerReply } from './replies.js';

export interface TemplateFallback {
  name: string;
  language: Language;
  parameters: string[];
}

export interface QueuedReply {
  reply: CustomerReply;
  fallback?: TemplateFallback;
  essential: boolean;
}

export async function enqueueReply(
  db: pg.PoolClient,
  recipient: number | string,
  key: string,
  payload: QueuedReply,
  subject?: number,
): Promise<void> {
  const reply = payload.reply;
  const pieces = reply.type === 'text' ? (reply.text.match(/[\s\S]{1,4000}/gu) ?? []) : [];
  const messages =
    pieces.length > 1
      ? pieces.map((text) => ({ ...payload, reply: { type: 'text' as const, text } }))
      : [payload];
  for (const [index, message] of messages.entries()) {
    await db.query(
      `INSERT INTO outbound_messages (user_id, dedupe_key, kind, template_name, payload, subject_user_id)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (dedupe_key) DO NOTHING`,
      [
        recipient,
        index ? `${key}:part:${index}` : key,
        message.reply.type,
        message.fallback?.name ?? null,
        JSON.stringify(message),
        subject ?? null,
      ],
    );
  }
}

async function queueForSuppliers(
  flow: Flow,
  key: string,
  build: (language: Language) => QueuedReply,
): Promise<number> {
  const { rows } = await flow.db.query<{ id: string; language: string | null }>(
    "SELECT id, language FROM users WHERE role IN ('owner', 'manager') AND NOT blocked AND phone IS NOT NULL ORDER BY id",
  );
  for (const row of rows) {
    const language =
      flow.config.languages.enabled.find((value) => value === row.language) ??
      flow.config.languages.default;
    await enqueueReply(flow.db, row.id, `supplier:${row.id}:${key}`, build(language), flow.userId);
  }
  return rows.length;
}

export async function queueSupplierEvent(
  flow: Flow,
  booking: Booking,
  when: string,
  name: string,
  key: string,
): Promise<void> {
  await queueForSuppliers(flow, key, (language) => {
    const code = booking.code ?? '';
    const status = t(language, `status.${booking.status}`);
    return {
      reply: { type: 'text', text: t(language, 'supplier.bookingEvent', { code, status, when }) },
      fallback: { name, language, parameters: [code, status, when] },
      essential: true,
    };
  });
}

export async function relayToSuppliers(
  flow: Flow,
  phone: string,
  key: string,
  message?: string,
): Promise<number> {
  return queueForSuppliers(flow, key, (language) => ({
    reply: {
      type: 'text',
      text:
        message === undefined
          ? t(language, 'handoff.alert', { phone })
          : t(language, 'handoff.forwarded', { phone, text: message }),
    },
    fallback: { name: 'supplier_handoff_request', language, parameters: [phone] },
    essential: true,
  }));
}

export async function hasActiveBookings(flow: Flow): Promise<boolean> {
  const { rowCount } = await flow.db.query(
    'SELECT 1 FROM bookings WHERE user_id = $1 AND status = ANY($2) LIMIT 1',
    [flow.userId, ACTIVE_STATUSES],
  );
  return Boolean(rowCount);
}

export async function eraseCustomer(flow: Flow): Promise<void> {
  const values = [flow.userId];
  await flow.db.query(
    'UPDATE users SET phone = NULL, name = NULL, language = NULL, opted_out_at = NULL WHERE id = $1',
    values,
  );
  await flow.db.query('DELETE FROM conversations WHERE user_id = $1', values);
  await flow.db.query('DELETE FROM addresses WHERE user_id = $1', values);
  await flow.db.query('UPDATE bookings SET address_text = NULL WHERE user_id = $1', values);
  await flow.db.query(
    'UPDATE inbound_messages SET payload = NULL, processed_at = COALESCE(processed_at, $2) WHERE user_id = $1',
    [flow.userId, flow.now],
  );
  await flow.db.query(
    `UPDATE outbound_messages SET payload = NULL,
       status = CASE WHEN status = 'queued' THEN 'dead' ELSE status END
     WHERE user_id = $1 OR subject_user_id = $1`,
    values,
  );
}

export async function optOut(flow: Flow): Promise<void> {
  await flow.db.query('UPDATE users SET opted_out_at = COALESCE(opted_out_at, $2) WHERE id = $1', [
    flow.userId,
    flow.now,
  ]);
  await flow.db.query(
    `UPDATE outbound_messages SET status = 'dead', payload = NULL
     WHERE user_id = $1 AND status = 'queued' AND payload->>'essential' = 'false'`,
    [flow.userId],
  );
}
