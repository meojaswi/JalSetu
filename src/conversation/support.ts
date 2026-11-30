import { ACTIVE_STATUSES } from '../booking/index.js';
import { t } from '../i18n/index.js';
import { fallback, queueForSuppliers } from '../notifications/outbox.js';
import type { Flow } from './booking-flow.js';

export async function relayToSuppliers(
  flow: Flow,
  phone: string,
  key: string,
  message?: string,
): Promise<number> {
  return queueForSuppliers(
    flow.db,
    flow.config,
    key,
    (language) => ({
      reply: {
        type: 'text',
        text:
          message === undefined
            ? t(language, 'handoff.alert', { phone })
            : t(language, 'handoff.forwarded', { phone, text: message }),
      },
      fallback: fallback(flow.config, language, 'supplier_handoff_request', [phone]),
      essential: true,
    }),
    flow.userId,
  );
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
  await flow.db.query(
    "DELETE FROM admin_sessions WHERE context->'relatedCustomers' @> jsonb_build_array($1::bigint)",
    values,
  );
  await flow.db.query('DELETE FROM addresses WHERE user_id = $1', values);
  await flow.db.query('UPDATE bookings SET address_text = NULL WHERE user_id = $1', values);
  await flow.db.query(
    'UPDATE inbound_messages SET payload = NULL, processed_at = COALESCE(processed_at, $2) WHERE user_id = $1',
    [flow.userId, flow.now],
  );
  await flow.db.query(
    `UPDATE outbound_messages SET payload = NULL,
       status = CASE WHEN status = 'queued' THEN 'dead' ELSE status END
     WHERE user_id = $1 OR subject_user_id = $1 OR payload->'relatedCustomers' @> jsonb_build_array($1::bigint)`,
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
