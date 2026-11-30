import type pg from 'pg';
import {
  bookingWindow,
  CAPACITY_STATUSES,
  policyFromConfig,
  slotTimingRefusal,
} from '../booking/index.js';
import { addMinutes, localDate, localTime } from '../booking/time.js';
import type { ClientConfig } from '../config/schema.js';
import { withTransaction } from '../db/pool.js';
import { formatRupees } from '../i18n/format.js';
import { t } from '../i18n/index.js';
import type { Job } from '../scheduler/index.js';
import {
  enqueueReply,
  fallback,
  queueForSuppliers,
  recipientLanguage,
  suppliers,
  templateLanguage,
} from './outbox.js';
import { renderReport, reportTotals } from './reports.js';

const minute = 60_000;
const approvalWarningMinutes = 5;
type Task = (db: pg.PoolClient, config: ClientConfig, now: Date) => Promise<number>;

interface DueOrder {
  id: string;
  code: string;
  user_id: string;
  slot_id: string;
  reschedule_count: number;
  language: string | null;
  date: string;
  window: string;
  lead: number;
  starts_at: Date;
}

export async function queueReminders(
  db: pg.PoolClient,
  config: ClientConfig,
  now: Date,
): Promise<number> {
  const leads = [...new Set(config.notifications.reminders_minutes_before)].sort((a, b) => b - a);
  const longestLead = leads[0];
  if (longestLead === undefined) return 0;
  const nextLead = new Map(leads.map((lead, index) => [lead, leads[index + 1] ?? 0]));
  const { rows } = await db.query<DueOrder>(
    `SELECT b.id,b.code,b.user_id,b.slot_id,b.reschedule_count,u.language,chosen.lead,s.starts_at,
       to_char(s.date,'YYYY-MM-DD') AS date,
       to_char(s.start_time,'HH24:MI') || '–' || to_char(s.end_time,'HH24:MI') AS window
     FROM bookings b JOIN users u ON u.id=b.user_id JOIN slots s ON s.id=b.slot_id
     CROSS JOIN LATERAL (
       SELECT min(lead) AS lead FROM unnest($2::int[]) AS offsets(lead)
       WHERE s.starts_at - make_interval(mins => lead) <= $1
     ) chosen
     WHERE b.status='CONFIRMED' AND b.code IS NOT NULL AND NOT b.is_test
       AND u.phone IS NOT NULL AND NOT u.blocked AND s.starts_at > $1
       AND s.starts_at <= $3 AND chosen.lead IS NOT NULL
     ORDER BY s.starts_at,b.id`,
    [now, leads, addMinutes(now, longestLead)],
  );
  let count = 0;
  for (const order of rows) {
    const language = recipientLanguage(config, order.language);
    const when = order.date + ' · ' + order.window;
    const key = 'reminder:' + order.id + ':' + order.reschedule_count + ':' + order.lead;
    const bookingId = Number(order.id);
    if (
      await enqueueReply(
        db,
        order.user_id,
        key,
        {
          reply: {
            type: 'text',
            text: t(language, 'notification.reminder', { code: order.code, when }),
          },
          fallback: fallback(config, language, 'delivery_reminder', [order.code, when]),
          delivery: {
            bookingId,
            critical: true,
            guard: {
              status: 'CONFIRMED',
              slotId: Number(order.slot_id),
              revision: order.reschedule_count,
              expiresAt: addMinutes(
                order.starts_at,
                -(nextLead.get(order.lead) ?? 0),
              ).toISOString(),
            },
          },
          essential: true,
        },
        Number(order.user_id),
      )
    )
      count++;
  }
  return count;
}

export async function queueApprovalWarnings(
  db: pg.PoolClient,
  config: ClientConfig,
  now: Date,
): Promise<number> {
  const { rows } = await db.query<
    Pick<DueOrder, 'id' | 'code' | 'user_id' | 'slot_id' | 'reschedule_count'> & { expires: Date }
  >(
    `SELECT id,code,user_id,slot_id,reschedule_count,approval_expires_at AS expires
     FROM bookings WHERE status='PENDING' AND code IS NOT NULL AND NOT is_test
       AND approval_expires_at > $1 AND approval_expires_at <= $2
     ORDER BY approval_expires_at,id`,
    [now, addMinutes(now, approvalWarningMinutes)],
  );
  let count = 0;
  for (const order of rows) {
    const when = localTime(order.expires, config.business.timezone);
    count += await queueForSuppliers(
      db,
      config,
      'approval-warning:' + order.id + ':' + order.reschedule_count,
      (language) => ({
        reply: {
          type: 'text',
          text: t(language, 'notification.approvalWarning', { code: order.code, when }),
        },
        fallback: fallback(config, language, 'supplier_approval_expiring', [order.code, when]),
        delivery: {
          bookingId: Number(order.id),
          guard: {
            status: 'PENDING',
            slotId: Number(order.slot_id),
            revision: order.reschedule_count,
          },
        },
        essential: true,
      }),
      Number(order.user_id),
    );
  }
  return count;
}

interface AlertSlot {
  id: string;
  date: string;
  startsAt: Date;
  window: string;
  capacity: number;
  committed: number;
}

export async function queueSlotAlerts(
  db: pg.PoolClient,
  config: ClientConfig,
  now: Date,
): Promise<number> {
  const policy = policyFromConfig(config);
  const { first, last } = bookingWindow(policy, now);
  const { rows } = await db.query<AlertSlot>(
    `SELECT s.id,to_char(s.date,'YYYY-MM-DD') AS date,s.starts_at AS "startsAt",s.capacity,
       to_char(s.start_time,'HH24:MI') || '–' || to_char(s.end_time,'HH24:MI') AS window,
       count(b.id)::int AS committed
     FROM slots s LEFT JOIN bookings b ON b.slot_id=s.id AND b.status=ANY($4) AND NOT b.is_test
     WHERE s.date BETWEEN $1 AND $2 AND s.starts_at > $3 AND s.status IN ('OPEN','FULL') AND s.capacity > 0
       AND NOT EXISTS (SELECT 1 FROM holidays h WHERE h.date=s.date)
       AND NOT EXISTS (SELECT 1 FROM closed_delivery_days d WHERE d.date=s.date)
     GROUP BY s.id ORDER BY s.starts_at,s.id`,
    [first, last, now, CAPACITY_STATUSES.filter((status) => status !== 'HELD')],
  );
  const admins = await suppliers(db, config);
  if (!admins.length) return 0;
  const days = new Map<string, { total: number; full: number }>();
  let count = 0;
  for (const slot of rows) {
    if (slotTimingRefusal(slot, policy, now)) continue;
    const remaining = slot.capacity - slot.committed;
    const day = days.get(slot.date) ?? { total: 0, full: 0 };
    day.total++;
    if (remaining <= 0) day.full++;
    days.set(slot.date, day);
    if (!slot.committed || remaining > 1) continue;
    const key = 'slot-alert:' + slot.id + ':' + (remaining <= 0 ? 'full' : 'near');
    for (const { id, language } of admins) {
      const when = slot.date + ' · ' + slot.window;
      const rendered = t(
        language,
        remaining <= 0 ? 'notification.slotFull' : 'notification.slotNear',
        { when },
      );
      const approvedLanguage = templateLanguage(config, language);
      const state = t(
        approvedLanguage,
        remaining <= 0 ? 'notification.full' : 'notification.oneLeft',
      );
      if (
        await enqueueReply(db, id, key + ':' + id, {
          reply: { type: 'text', text: rendered },
          fallback: fallback(config, language, 'supplier_slot_alert', [when, state]),
          essential: true,
        })
      )
        count++;
    }
  }
  for (const [date, day] of days) {
    if (day.full !== day.total) continue;
    for (const { id, language } of admins) {
      const approvedLanguage = templateLanguage(config, language);
      if (
        await enqueueReply(db, id, 'day-full:' + date + ':' + id, {
          reply: { type: 'text', text: t(language, 'notification.dayFull', { date }) },
          fallback: fallback(config, language, 'supplier_slot_alert', [
            date,
            t(approvedLanguage, 'notification.dayFullState'),
          ]),
          essential: true,
        })
      )
        count++;
    }
  }
  return count;
}

export async function queueDailySummary(
  db: pg.PoolClient,
  config: ClientConfig,
  now: Date,
): Promise<number> {
  const time = config.notifications.daily_summary_time;
  const zone = config.business.timezone;
  if (!time || localTime(now, zone) < time) return 0;
  const date = localDate(now, zone);
  const key = 'daily-summary:' + date;
  const admins = await suppliers(db, config);
  const { rows } = await db.query<{ dedupe_key: string }>(
    'SELECT dedupe_key FROM outbound_messages WHERE dedupe_key=ANY($1::text[])',
    [admins.map(({ id }) => key + ':' + id)],
  );
  const sentKeys = new Set(rows.map((row) => row.dedupe_key));
  const recipients = admins.filter(({ id }) => !sentKeys.has(key + ':' + id));
  if (!recipients.length) return 0;
  const totals = await reportTotals(db, date, 'today');
  let count = 0;
  for (const { id, language } of recipients) {
    const approvedLanguage = templateLanguage(config, language);
    const summary = t(approvedLanguage, 'notification.summaryTotals', {
      total: totals.total,
      delivered: totals.delivered,
      cancelled: totals.cancelled,
      failed: totals.failed,
      revenue: formatRupees(totals.revenue),
    });
    if (
      await enqueueReply(db, id, key + ':' + id, {
        reply: {
          type: 'text',
          text: renderReport(
            language,
            totals,
            'today',
            t(language, 'notification.summary', { date }),
          ),
        },
        fallback: fallback(config, language, 'supplier_daily_summary', [date, summary]),
        essential: true,
      })
    )
      count++;
  }
  return count;
}

export async function queueDeliveryFailures(
  db: pg.PoolClient,
  config: ClientConfig,
): Promise<number> {
  const admins = await suppliers(db, config);
  if (!admins.length) return 0;
  const { rows } = await db.query<{ id: string; code: string; owner_id: string; role: string }>(
    `SELECT o.id,b.code,b.user_id AS owner_id,u.role
     FROM outbound_messages o JOIN bookings b ON b.id=(o.payload->'delivery'->>'bookingId')::bigint
     JOIN users u ON u.id=o.user_id
     WHERE o.status IN ('failed','dead') AND o.failure_alerted_at IS NULL
       AND o.payload->'delivery'->>'critical'='true' AND b.code IS NOT NULL AND NOT b.is_test
       AND coalesce(o.last_error,'') NOT IN ('notification superseded','delivery suppressed')
     ORDER BY o.id LIMIT 100 FOR UPDATE OF o SKIP LOCKED`,
  );
  let count = 0;
  for (const row of rows) {
    for (const { id, language } of admins) {
      const recipient = row.role === 'customer' ? 'notification.customer' : 'notification.supplier';
      const approvedLanguage = templateLanguage(config, language);
      if (
        await enqueueReply(
          db,
          id,
          'delivery-failure:' + row.id + ':' + id,
          {
            reply: {
              type: 'text',
              text: t(language, 'notification.deliveryFailure', {
                code: row.code,
                recipient: t(language, recipient),
              }),
            },
            fallback: fallback(config, language, 'supplier_delivery_failure', [
              row.code,
              t(approvedLanguage, recipient),
            ]),
            essential: true,
          },
          Number(row.owner_id),
        )
      )
        count++;
    }
    await db.query('UPDATE outbound_messages SET failure_alerted_at=now() WHERE id=$1', [row.id]);
  }
  return count;
}

export function notificationJobs(
  pool: pg.Pool,
  config: ClientConfig,
  clock = () => new Date(),
): Job[] {
  const job = (name: string, everyMs: number, task: Task): Job => ({
    name,
    everyMs,
    runOnStart: true,
    run: async () => ({ queued: await withTransaction(pool, (db) => task(db, config, clock())) }),
  });
  return [
    job('delivery-reminders', 5 * minute, queueReminders),
    job('approval-warnings', minute, queueApprovalWarnings),
    job('slot-alerts', minute, queueSlotAlerts),
    job('daily-summary', minute, queueDailySummary),
    job('booking-delivery-failures', minute, queueDeliveryFailures),
  ];
}
