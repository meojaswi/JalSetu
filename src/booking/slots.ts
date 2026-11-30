import type pg from 'pg';
import type { ClientConfig } from '../config/schema.js';
import { withTransaction } from '../db/pool.js';
import { bookingWindow, slotTimingRefusal, type BookingPolicy } from './policy.js';
import { CAPACITY_STATUSES } from './states.js';
import { addDays, dayOfWeek, zonedToUtc, type LocalDate } from './time.js';

export type Db = pg.Pool | pg.PoolClient;

export type SlotStatus = 'OPEN' | 'FULL' | 'DISABLED' | 'CLOSED';

export interface Slot {
  id: number;
  date: LocalDate;
  startTime: string;
  endTime: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  bookedCount: number;
  status: SlotStatus;
  source: 'template' | 'manual';
}

export const SLOT_COLUMNS = `
  s.id, to_char(s.date, 'YYYY-MM-DD') AS date,
  to_char(s.start_time, 'HH24:MI') AS start_time, to_char(s.end_time, 'HH24:MI') AS end_time,
  s.starts_at, s.ends_at, s.capacity, s.booked_count, s.status, s.source`;

export function toSlot(row: Record<string, unknown>): Slot {
  return {
    id: Number(row.id),
    date: row.date as string,
    startTime: row.start_time as string,
    endTime: row.end_time as string,
    startsAt: row.starts_at as Date,
    endsAt: row.ends_at as Date,
    capacity: row.capacity as number,
    bookedCount: row.booked_count as number,
    status: row.status as SlotStatus,
    source: row.source as Slot['source'],
  };
}

export async function getSlot(db: Db, id: number, lock = false): Promise<Slot | null> {
  const { rows } = await db.query(
    `SELECT ${SLOT_COLUMNS} FROM slots s WHERE s.id = $1 ${lock ? 'FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0] ? toSlot(rows[0] as Record<string, unknown>) : null;
}

/**
 * Fills the rolling booking window from the weekly template. Holidays are skipped and
 * existing slots, including supplier edits and disabled slots, are never changed.
 * Safe to run any number of times. Returns the number of slots created.
 */
export async function generateSlots(
  db: Db,
  policy: BookingPolicy,
  now: Date,
  days = policy.bookingWindowDays,
): Promise<number> {
  return 'release' in db
    ? generateSlotsInTransaction(db, policy, now, days)
    : withTransaction(db, (client) => generateSlotsInTransaction(client, policy, now, days));
}

export async function lockSlotStructure(db: pg.PoolClient): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('jalsetu.slot_structure'))");
}

async function generateSlotsInTransaction(
  db: pg.PoolClient,
  policy: BookingPolicy,
  now: Date,
  days: number,
): Promise<number> {
  await lockSlotStructure(db);
  const { first, last } = bookingWindow({ ...policy, bookingWindowDays: days }, now);
  const { rows: holidayRows } = await db.query<{ date: string }>(
    `SELECT to_char(date, 'YYYY-MM-DD') AS date FROM holidays WHERE date BETWEEN $1 AND $2
     UNION SELECT to_char(date, 'YYYY-MM-DD') FROM closed_delivery_days WHERE date BETWEEN $1 AND $2`,
    [first, last],
  );
  const holidays = new Set(holidayRows.map((row) => row.date));
  const hoursResult = await db.query<{ value: ClientConfig['hours'] }>(
    "SELECT value FROM settings WHERE key='hours'",
  );
  const hours = hoursResult.rows[0]?.value;

  const columns = {
    date: [] as string[],
    start: [] as string[],
    end: [] as string[],
    startsAt: [] as Date[],
    endsAt: [] as Date[],
    capacity: [] as number[],
  };
  for (let date = first; date <= last; date = addDays(date, 1)) {
    if (holidays.has(date)) continue;
    const day = dayOfWeek(date);
    const opening = hours?.[day];
    for (const slot of policy.slotTemplate[day] ?? []) {
      if (hours && (!opening || slot.start < opening.open || slot.end > opening.close)) continue;
      const startsAt = zonedToUtc(date, slot.start, policy.timeZone);
      if (startsAt <= now) continue;
      columns.date.push(date);
      columns.start.push(slot.start);
      columns.end.push(slot.end);
      columns.startsAt.push(startsAt);
      columns.endsAt.push(zonedToUtc(date, slot.end, policy.timeZone));
      columns.capacity.push(slot.capacity);
    }
  }
  if (columns.date.length === 0) return 0;

  const result = await db.query(
    `INSERT INTO slots (date, start_time, end_time, starts_at, ends_at, capacity, source)
     SELECT d, st, et, sa, ea, c, 'template'
     FROM unnest($1::date[], $2::time[], $3::time[], $4::timestamptz[], $5::timestamptz[],
                 $6::int[]) AS t(d, st, et, sa, ea, c)
     WHERE NOT EXISTS (SELECT 1 FROM slots s WHERE s.date=d AND s.source='manual'
       AND s.start_time < et AND s.end_time > st)
     ON CONFLICT (date, start_time, end_time) DO NOTHING`,
    [columns.date, columns.start, columns.end, columns.startsAt, columns.endsAt, columns.capacity],
  );
  return result.rowCount ?? 0;
}

/**
 * Takes one unit of capacity if the slot is open, has space and is before cut-off (D-020).
 * This single statement is the only place capacity is taken.
 */
export async function reserveCapacity(
  db: Db,
  slotId: number,
  policy: BookingPolicy,
  now: Date,
): Promise<boolean> {
  const result = await db.query(
    `UPDATE slots
     SET booked_count = booked_count + 1,
         status = CASE WHEN booked_count + 1 >= capacity THEN 'FULL' ELSE status END,
         version = version + 1
     WHERE id = $1
       AND status = 'OPEN'
       AND booked_count < capacity
       AND starts_at - make_interval(mins => $2) > $3`,
    [slotId, policy.cutoffMinutes, now],
  );
  return result.rowCount === 1;
}

/** Gives back one unit of capacity. Never reopens a DISABLED or CLOSED slot (flow.md 6.2). */
export async function releaseCapacity(db: Db, slotId: number): Promise<void> {
  await db.query(
    `UPDATE slots
     SET booked_count = booked_count - 1,
         status = CASE WHEN status = 'FULL' THEN 'OPEN' ELSE status END,
         version = version + 1
     WHERE id = $1`,
    [slotId],
  );
}

export interface AvailableSlot extends Slot {
  remaining: number;
}

/** Day-level closures are independent of individual slot overrides. */
export async function deliveryDayClosed(db: Db, date: LocalDate): Promise<boolean> {
  const { rows } = await db.query<{ closed: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM holidays WHERE date = $1)
       OR EXISTS (SELECT 1 FROM closed_delivery_days WHERE date = $1) AS closed`,
    [date],
  );
  return rows[0]?.closed ?? false;
}

/** Slots a customer can book on a date: open, before cut-off, with space (C-06). */
export async function availableSlots(
  db: Db,
  policy: BookingPolicy,
  date: LocalDate,
  now: Date,
): Promise<AvailableSlot[]> {
  const { rows } = await db.query(
    `SELECT ${SLOT_COLUMNS} FROM slots s
     WHERE s.date = $1 AND s.status = 'OPEN' AND s.booked_count < s.capacity
       AND NOT EXISTS (SELECT 1 FROM holidays h WHERE h.date = s.date)
       AND NOT EXISTS (SELECT 1 FROM closed_delivery_days d WHERE d.date = s.date)
       AND s.starts_at - make_interval(mins => $2) > $3
     ORDER BY s.starts_at`,
    [date, policy.cutoffMinutes, now],
  );
  return rows
    .map((row) => toSlot(row as Record<string, unknown>))
    .filter((slot) => slotTimingRefusal(slot, policy, now) === null)
    .map((slot) => ({ ...slot, remaining: slot.capacity - slot.bookedCount }));
}

/** Dates in the booking window that still have a bookable slot, earliest first. */
export async function availableDates(
  db: Db,
  policy: BookingPolicy,
  now: Date,
  limit = policy.bookingWindowDays,
): Promise<LocalDate[]> {
  const { first, last } = bookingWindow(policy, now);
  const { rows } = await db.query(
    `SELECT ${SLOT_COLUMNS} FROM slots s
     WHERE s.date BETWEEN $1 AND $2 AND s.status = 'OPEN' AND s.booked_count < s.capacity
       AND NOT EXISTS (SELECT 1 FROM holidays h WHERE h.date = s.date)
       AND NOT EXISTS (SELECT 1 FROM closed_delivery_days d WHERE d.date = s.date)
       AND s.starts_at - make_interval(mins => $3) > $4
     ORDER BY s.starts_at`,
    [first, last, policy.cutoffMinutes, now],
  );
  const dates = new Set<LocalDate>();
  for (const row of rows) {
    const slot = toSlot(row as Record<string, unknown>);
    if (slotTimingRefusal(slot, policy, now) === null) dates.add(slot.date);
    if (dates.size >= limit) break;
  }
  return [...dates];
}

/** Marks slots that have ended as CLOSED. Returns how many changed. */
export async function closePastSlots(db: Db, now: Date): Promise<number> {
  const result = await db.query(
    `UPDATE slots SET status = 'CLOSED', version = version + 1
     WHERE status <> 'CLOSED' AND ends_at <= $1`,
    [now],
  );
  return result.rowCount ?? 0;
}

export interface SlotDrift {
  slotId: number;
  bookedCount: number;
  actualCount: number;
  capacity: number;
  status: SlotStatus;
  problem: 'count' | 'status';
}

/**
 * Compares each slot counter with the bookings that use capacity, and checks that
 * OPEN and FULL match the count. Reports drift; never corrects it (flow.md section 11).
 */
export async function reconcile(db: Db): Promise<SlotDrift[]> {
  const { rows } = await db.query(
    `SELECT s.id, s.booked_count, s.capacity, s.status, count(b.id)::int AS actual
     FROM slots s
     LEFT JOIN bookings b ON b.slot_id = s.id AND b.status = ANY($1)
     GROUP BY s.id
     HAVING s.booked_count <> count(b.id)
         OR (s.status = 'FULL' AND s.booked_count < s.capacity)
         OR (s.status = 'OPEN' AND s.booked_count >= s.capacity)
     ORDER BY s.id`,
    [CAPACITY_STATUSES],
  );
  return rows.map((row: Record<string, unknown>) => {
    const bookedCount = row.booked_count as number;
    const actualCount = row.actual as number;
    return {
      slotId: Number(row.id),
      bookedCount,
      actualCount,
      capacity: row.capacity as number,
      status: row.status as SlotStatus,
      problem: bookedCount === actualCount ? 'status' : 'count',
    };
  });
}
