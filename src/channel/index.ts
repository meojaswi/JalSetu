import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { ClientConfig } from '../config/schema.js';
import { withTransaction } from '../db/pool.js';
import type { Job } from '../scheduler/index.js';
import { sendDueReplies, processPendingMessages } from './worker.js';
import { cloudTransport, type WhatsAppCredentials, type WhatsAppTransport } from './whatsapp.js';

export { cloudTransport, type WhatsAppCredentials, type WhatsAppTransport } from './whatsapp.js';

export interface WhatsAppChannel {
  register: (app: FastifyInstance) => void;
  jobs: Job[];
}

const verification = z.object({
  'hub.mode': z.literal('subscribe'),
  'hub.verify_token': z.string(),
  'hub.challenge': z.string().regex(/^\d{1,64}$/),
});
const envelope = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          field: z.string(),
          value: z.object({
            metadata: z.object({ phone_number_id: z.string() }).optional(),
            messages: z.array(z.unknown()).optional(),
            statuses: z.array(z.unknown()).optional(),
          }),
        }),
      ),
    }),
  ),
});
const message = z.object({
  id: z.string().min(1).max(256),
  from: z.string().regex(/^[1-9]\d{7,14}$/),
  timestamp: z
    .string()
    .regex(/^\d{10}$/)
    .optional(),
  type: z.string(),
  text: z.object({ body: z.string().max(8192) }).optional(),
  interactive: z
    .object({
      button_reply: z.object({ id: z.string().max(256) }).optional(),
      list_reply: z.object({ id: z.string().max(256) }).optional(),
    })
    .optional(),
});
const delivery = z.object({
  id: z.string().min(1).max(256),
  status: z.enum(['sent', 'delivered', 'read', 'failed']),
});

function safeEqual(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && timingSafeEqual(left, right);
}

function signed(raw: Buffer, signature: string | string[] | undefined, secret: string): boolean {
  if (typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  return safeEqual(
    Buffer.from(signature.slice(7), 'hex'),
    createHmac('sha256', secret).update(raw).digest(),
  );
}

async function record(
  pool: pg.Pool,
  config: ClientConfig,
  body: z.infer<typeof envelope>,
): Promise<void> {
  const changes = body.entry
    .flatMap((entry) => entry.changes)
    .filter(
      ({ field, value }) =>
        field === 'messages' && value.metadata?.phone_number_id === config.whatsapp.phone_number_id,
    );
  if (!changes.length) return;
  await withTransaction(pool, async (db) => {
    const receivedAt = new Date();
    for (const { value } of changes) {
      for (const item of value.messages ?? []) {
        const parsed = message.safeParse(item);
        if (!parsed.success) continue;
        const { id, from, timestamp, type, text, interactive } = parsed.data;
        const phone = `+${from}`;
        const choice = interactive?.button_reply?.id ?? interactive?.list_reply?.id;
        const input =
          type === 'text' && text
            ? { type: 'text', text: text.body }
            : type === 'interactive' && choice
              ? { type: 'choice', id: choice }
              : { type: 'media' };
        const at = timestamp
          ? new Date(Math.min(Number(timestamp) * 1000, receivedAt.getTime()))
          : receivedAt;
        // Avoid recreating a deleted identity when Meta redelivers its final message.
        const inserted = await db.query(
          `INSERT INTO inbound_messages (wa_message_id, type, payload, received_at)
           VALUES ($1, $2, $3, $4) ON CONFLICT (wa_message_id) DO NOTHING`,
          [id, input.type, JSON.stringify(input), at],
        );
        if (!inserted.rowCount) continue;
        const {
          rows: [user],
        } = await db.query<{ id: string }>(
          'INSERT INTO users (phone) VALUES ($1) ON CONFLICT (phone) DO UPDATE SET phone = EXCLUDED.phone RETURNING id',
          [phone],
        );
        await db.query('UPDATE inbound_messages SET user_id = $2 WHERE wa_message_id = $1', [
          id,
          user?.id,
        ]);
      }
      for (const item of value.statuses ?? []) {
        const parsed = delivery.safeParse(item);
        if (!parsed.success) continue;
        await db.query(
          `UPDATE outbound_messages SET status = $2, updated_at = now()
           WHERE wa_message_id = $1 AND (
             (status = 'sent' AND $2 IN ('delivered', 'read', 'failed')) OR
             (status = 'delivered' AND $2 = 'read')
           )`,
          [parsed.data.id, parsed.data.status],
        );
      }
    }
  });
}

export function createWhatsAppChannel(
  pool: pg.Pool,
  config: ClientConfig,
  credentials: WhatsAppCredentials,
  transport: WhatsAppTransport = cloudTransport(config.whatsapp.phone_number_id, credentials),
): WhatsAppChannel {
  return {
    register(app) {
      void app.register((scope, _options, done) => {
        scope.removeContentTypeParser('application/json');
        scope.addContentTypeParser(
          'application/json',
          { parseAs: 'buffer' },
          (_request, body, next) => next(null, body),
        );
        scope.get('/webhook', (request, reply) => {
          const query = verification.safeParse(request.query);
          if (
            !query.success ||
            !safeEqual(
              Buffer.from(query.data['hub.verify_token']),
              Buffer.from(credentials.verifyToken),
            )
          ) {
            return reply.code(403).send();
          }
          return reply.type('text/plain').send(query.data['hub.challenge']);
        });
        scope.post<{ Body: Buffer }>('/webhook', async (request, reply) => {
          const raw = request.body;
          if (
            !Buffer.isBuffer(raw) ||
            !signed(raw, request.headers['x-hub-signature-256'], credentials.appSecret)
          ) {
            return reply.code(401).send();
          }
          let body: unknown;
          try {
            body = JSON.parse(raw.toString('utf8')) as unknown;
          } catch {
            return reply.code(400).send();
          }
          const parsed = envelope.safeParse(body);
          if (!parsed.success) return reply.code(400).send();
          await record(pool, config, parsed.data);
          return reply.code(200).send();
        });
        done();
      });
    },
    jobs: [
      {
        name: 'whatsapp_inbound',
        everyMs: 500,
        runOnStart: true,
        run: async () => ({ processed: await processPendingMessages(pool, config, transport) }),
      },
      {
        name: 'whatsapp_outbound',
        everyMs: 500,
        runOnStart: true,
        run: async () => ({ sent: await sendDueReplies(pool, transport) }),
      },
    ],
  };
}
