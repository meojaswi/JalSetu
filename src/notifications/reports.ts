import type pg from 'pg';
import { addDays } from '../booking/time.js';
import type { Language } from '../config/schema.js';
import { formatLitres, formatRupees } from '../i18n/format.js';
import { t } from '../i18n/index.js';

export interface ReportTotals {
  total: number;
  delivered: number;
  cancelled: number;
  failed: number;
  litres: number;
  expected: number;
  revenue: number;
  areas: string[];
  trend: { day: string; count: number }[];
  newCustomers: number;
  repeatCustomers: number;
}

export type ReportPeriod = 'today' | 'month';

export async function reportTotals(
  db: pg.PoolClient,
  date: string,
  period: ReportPeriod,
): Promise<ReportTotals> {
  const month = period === 'month';
  const start = month ? date.slice(0, 7) + '-01' : date;
  const {
    rows: [totals],
  } = await db.query<ReportTotals>(
    `WITH relevant AS MATERIALIZED (
      SELECT b.user_id,b.area_id,b.status,b.qty_litres,b.price,s.date
      FROM bookings b JOIN slots s ON s.id=b.slot_id
      WHERE b.code IS NOT NULL AND NOT b.is_test AND s.date >= $1 AND s.date < $2
    ), customer_history AS (
      SELECT c.user_id, EXISTS (
        SELECT 1 FROM bookings b JOIN slots s ON s.id=b.slot_id
        WHERE b.user_id=c.user_id AND NOT b.is_test AND b.code IS NOT NULL AND s.date < $1
      ) AS repeat
      FROM (SELECT DISTINCT user_id FROM relevant) c WHERE $3::boolean
    )
    SELECT count(*)::int AS total,
      count(*) FILTER (WHERE status='DELIVERED')::int AS delivered,
      count(*) FILTER (WHERE status='CANCELLED')::int AS cancelled,
      count(*) FILTER (WHERE status='FAILED')::int AS failed,
      coalesce(sum(qty_litres) FILTER (WHERE status='DELIVERED'),0)::float8 AS litres,
      coalesce(sum(price) FILTER (WHERE status IN ('PENDING','CONFIRMED','DISPATCHED','DELIVERED')),0)::float8 AS expected,
      coalesce(sum(price) FILTER (WHERE status='DELIVERED'),0)::float8 AS revenue,
      coalesce((SELECT array_agg(top.name ORDER BY top.count DESC,top.name) FROM (
        SELECT a.name,count(*) AS count FROM relevant r JOIN areas a ON a.id=r.area_id
        GROUP BY a.id,a.name ORDER BY count(*) DESC,a.name LIMIT 5
      ) top),'{}') AS areas,
      coalesce((SELECT jsonb_agg(daily ORDER BY daily.day) FROM (
        SELECT to_char(date,'DD') AS day,count(*)::int AS count FROM relevant
        WHERE $3::boolean GROUP BY date
      ) daily),'[]') AS trend,
      (SELECT count(*)::int FROM customer_history WHERE NOT repeat) AS "newCustomers",
      (SELECT count(*)::int FROM customer_history WHERE repeat) AS "repeatCustomers"
    FROM relevant`,
    [start, addDays(date, 1), month],
  );
  if (!totals) throw new Error('Booking report query did not return totals');
  return totals;
}

export function renderReport(
  language: Language,
  totals: ReportTotals,
  period: ReportPeriod,
  heading?: string,
): string {
  const text = t(language, 'admin.reportText', {
    total: totals.total,
    delivered: totals.delivered,
    cancelled: totals.cancelled,
    failed: totals.failed,
    period: heading ?? t(language, period === 'today' ? 'admin.reportToday' : 'admin.reportMonth'),
    litres: formatLitres(totals.litres),
    expected: formatRupees(totals.expected),
    revenue: formatRupees(totals.revenue),
    areas: totals.areas.join(', ') || '—',
  });
  if (period === 'today') return text;
  return (
    text +
    '\n\n' +
    t(language, 'admin.reportMonthExtra', {
      new: totals.newCustomers,
      repeat: totals.repeatCustomers,
      trend: totals.trend.map((row) => row.day + ': ' + row.count).join(' · ') || '—',
    })
  );
}
