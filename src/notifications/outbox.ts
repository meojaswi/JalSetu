import type pg from 'pg';
import type { ClientConfig, Language } from '../config/schema.js';
import type { CustomerReply } from '../conversation/replies.js';

export interface TemplateFallback {
  name: string;
  language: Language;
  parameters: string[];
}

export interface BookingDelivery {
  bookingId: number;
  critical?: boolean;
  guard?: {
    status: 'CONFIRMED' | 'PENDING';
    slotId: number;
    revision: number;
    expiresAt?: string;
  };
}

export interface NotificationOptions {
  fallback?: TemplateFallback;
  delivery?: BookingDelivery;
  notificationKey?: string;
}

export interface QueuedReply extends NotificationOptions {
  reply: CustomerReply;
  essential: boolean;
  relatedCustomers?: number[];
}

export function recipientLanguage(config: ClientConfig, stored: string | null): Language {
  return (
    config.languages.enabled.find((language) => language === stored) ?? config.languages.default
  );
}

export function templateLanguage(config: ClientConfig, language: Language): Language {
  const approved = config.whatsapp.template_languages;
  return !approved || approved.includes(language) ? language : (approved[0] ?? language);
}

export function fallback(
  config: ClientConfig,
  language: Language,
  name: string,
  parameters: string[],
): TemplateFallback {
  // Meta template text parameters must stay on one line.
  return {
    name,
    language: templateLanguage(config, language),
    parameters: parameters.map((value) => value.replace(/\s+/gu, ' ').trim() || '—'),
  };
}

export async function enqueueReply(
  db: pg.PoolClient,
  recipient: number | string,
  key: string,
  payload: QueuedReply,
  subject?: number,
): Promise<boolean> {
  const { notification, ...reply } = payload.reply;
  const queued = { ...payload, ...notification, reply };
  const baseKey = queued.notificationKey ? `${queued.notificationKey}:${recipient}` : key;
  const pieces = reply.type === 'text' ? (reply.text.match(/[\s\S]{1,4000}/gu) ?? []) : [];
  const messages =
    pieces.length > 1
      ? pieces.map((text) => ({ ...queued, reply: { type: 'text' as const, text } }))
      : [queued];
  let inserted = false;
  for (const [index, message] of messages.entries()) {
    const result = await db.query(
      `INSERT INTO outbound_messages (user_id, dedupe_key, kind, template_name, payload, subject_user_id)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (dedupe_key) DO NOTHING`,
      [
        recipient,
        index ? `${baseKey}:part:${index}` : baseKey,
        message.reply.type,
        message.fallback?.name ?? null,
        JSON.stringify(message),
        subject ?? null,
      ],
    );
    inserted = Boolean(result.rowCount) || inserted;
  }
  return inserted;
}

export interface Supplier {
  id: string;
  language: Language;
}

export async function suppliers(db: pg.PoolClient, config: ClientConfig): Promise<Supplier[]> {
  const { rows } = await db.query<{ id: string; language: string | null }>(
    "SELECT id, language FROM users WHERE role IN ('owner', 'manager') AND NOT blocked AND phone IS NOT NULL ORDER BY id",
  );
  return rows.map((row) => ({ id: row.id, language: recipientLanguage(config, row.language) }));
}

export async function queueForSuppliers(
  db: pg.PoolClient,
  config: ClientConfig,
  key: string,
  build: (language: Language) => QueuedReply,
  subject?: number,
): Promise<number> {
  let count = 0;
  for (const supplier of await suppliers(db, config)) {
    if (
      await enqueueReply(
        db,
        supplier.id,
        `supplier:${supplier.id}:${key}`,
        build(supplier.language),
        subject,
      )
    )
      count++;
  }
  return count;
}

export async function currentDelivery(
  db: pg.PoolClient,
  delivery: BookingDelivery | undefined,
  now: Date,
): Promise<boolean> {
  if (!delivery?.guard) return true;
  const { status, slotId, revision, expiresAt } = delivery.guard;
  if (expiresAt && Date.parse(expiresAt) <= now.getTime()) return false;
  const { rowCount } = await db.query(
    `SELECT 1 FROM bookings b JOIN slots s ON s.id=b.slot_id
     WHERE b.id=$1 AND b.status=$2 AND b.slot_id=$3 AND b.reschedule_count=$4
       AND s.starts_at > $5 AND ($2 <> 'PENDING' OR b.approval_expires_at > $5)`,
    [delivery.bookingId, status, slotId, revision, now],
  );
  return Boolean(rowCount);
}
