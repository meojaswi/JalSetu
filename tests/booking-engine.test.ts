import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  availableDates,
  availableSlots,
  BookingEngine,
  closePastSlots,
  generateSlots,
  getSlot,
  policyFromConfig,
  reconcile,
  type BookingDraft,
  type BookingPolicy,
} from '../src/booking/index.js';
import { zonedToUtc } from '../src/booking/time.js';
import { loadConfig } from '../src/config/load.js';
import { migrate } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { seed } from '../src/db/seed.js';
import { adminUrl, createTestDatabase } from './helpers/database.js';

// Monday 4 January 2027, 00:00 in India. The booking window runs to Sunday 10 January.
const START = new Date('2027-01-03T18:30:00Z');
const at = (date: string, time: string) => zonedToUtc(date, time, 'Asia/Kolkata');

describe.skipIf(!adminUrl)('booking engine', () => {
  const config = loadConfig('config/sample.yaml');
  const policy = policyFromConfig(config);
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let pool: pg.Pool;
  let now: Date;
  let product: { id: number; price: number };
  let surchargeArea: { id: number; surcharge: number };
  let plainArea: { id: number };

  const engineWith = (overrides: Partial<BookingPolicy> = {}) =>
    new BookingEngine(pool, { ...policy, ...overrides }, () => now);
  let engine: BookingEngine;

  beforeAll(async () => {
    database = await createTestDatabase();
    await migrate(database.url);
    pool = createPool(database.url, console.error);
    await seed(pool, config);
    const products = await pool.query<{ id: string; price: number }>(
      `SELECT id, price FROM products WHERE config_key = 'q5k'`,
    );
    product = { id: Number(products.rows[0]!.id), price: products.rows[0]!.price };
    const areas = await pool.query<{ id: string; name: string; surcharge: number }>(
      `SELECT id, name, surcharge FROM areas`,
    );
    const area = (name: string) => areas.rows.find((r) => r.name === name)!;
    surchargeArea = { id: Number(area('Varthur').id), surcharge: area('Varthur').surcharge };
    plainArea = { id: Number(area('Whitefield').id) };
  });

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  beforeEach(() => {
    now = START;
    engine = engineWith();
  });

  let phoneCounter = 8_000_000_000;
  async function newCustomers(count: number): Promise<number[]> {
    const first = phoneCounter;
    phoneCounter += count;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (phone) SELECT '+91' || g FROM generate_series($1::bigint, $2::bigint) g
       RETURNING id`,
      [first, first + count - 1],
    );
    return rows.map((r) => Number(r.id));
  }
  const newCustomer = async () => (await newCustomers(1))[0]!;

  // Each test gets its own one-minute slots on Wednesday 6 January, away from template slots.
  let slotCounter = 0;
  async function newSlot(capacity: number, date = '2027-01-06'): Promise<number> {
    const minute = 60 + slotCounter++;
    const time = (m: number) =>
      `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO slots (date, start_time, end_time, starts_at, ends_at, capacity, source)
       VALUES ($1, $2, $3, $4, $5, $6, 'manual') RETURNING id`,
      [
        date,
        time(minute),
        time(minute + 1),
        at(date, time(minute)),
        at(date, time(minute + 1)),
        capacity,
      ],
    );
    return Number(rows[0]!.id);
  }

  const draft = (userId: number, slotId: number, extra: Partial<BookingDraft> = {}) => ({
    userId,
    slotId,
    productId: product.id,
    areaId: plainArea.id,
    addressText: '12 Lake Road',
    paymentMode: 'cash' as const,
    ...extra,
  });
  let keyCounter = 0;
  const key = () => `confirm-${keyCounter++}`;

  const slotState = async (id: number) => {
    const slot = (await getSlot(pool, id))!;
    return { booked: slot.bookedCount, status: slot.status };
  };
  const startOf = async (id: number) => (await getSlot(pool, id))!.startsAt.getTime();
  const events = async (bookingId: number) =>
    (
      await pool.query<{
        from_status: string | null;
        to_status: string;
        reason: string | null;
        metadata: Record<string, unknown>;
      }>(
        `SELECT from_status, to_status, reason, metadata FROM booking_events
         WHERE booking_id = $1 ORDER BY id`,
        [bookingId],
      )
    ).rows;

  async function book(userId: number, slotId: number, extra: Partial<BookingDraft> = {}) {
    const result = await engine.confirm({
      idempotencyKey: key(),
      draft: draft(userId, slotId, extra),
    });
    if (!result.ok) throw new Error(`booking refused: ${result.reason}`);
    return result.booking;
  }

  describe('slot generation', () => {
    it('fills the window from the template, skips holidays and keeps edits', async () => {
      await pool.query(`INSERT INTO holidays (date) VALUES ('2027-01-08')`);
      const created = await generateSlots(pool, policy, START);
      // Mon-Sat 5 slots, Sun 2; Friday 8th is a holiday: 5 * 5 + 2 = 27.
      expect(created).toBe(27);
      const friday = await pool.query(`SELECT 1 FROM slots WHERE date = '2027-01-08'`);
      expect(friday.rowCount).toBe(0);

      await pool.query(
        `UPDATE slots SET capacity = 7, status = 'DISABLED'
         WHERE date = '2027-01-05' AND start_time = '08:00'`,
      );
      expect(await generateSlots(pool, policy, START)).toBe(0);
      const edited = await pool.query(
        `SELECT capacity, status FROM slots WHERE date = '2027-01-05' AND start_time = '08:00'`,
      );
      expect(edited.rows[0]).toEqual({ capacity: 7, status: 'DISABLED' });

      // A day later the window rolls forward by one day (Monday 11th).
      expect(await generateSlots(pool, policy, new Date(START.getTime() + 86_400_000))).toBe(5);
    });

    it('lists only open slots with space before cut-off', async () => {
      const morning = at('2027-01-04', '07:30');
      const slots = await availableSlots(pool, policy, '2027-01-04', morning);
      // 06:00 and 08:00 are past cut-off at 07:30.
      expect(slots.map((s) => s.startTime)).toEqual(['10:00', '14:00', '16:00']);
      expect(slots[0]!.remaining).toBe(3);

      const disabledDay = await availableSlots(pool, policy, '2027-01-05', morning);
      expect(disabledDay.map((s) => s.startTime)).not.toContain('08:00');

      const dates = await availableDates(pool, policy, morning, 3);
      expect(dates).toEqual(['2027-01-04', '2027-01-05', '2027-01-06']);
    });
  });

  describe('confirm', () => {
    it('books with a hold, a code and a price snapshot', async () => {
      const user = await newCustomer();
      const slot = await newSlot(2);
      const held = await engine.placeHold(draft(user, slot, { areaId: surchargeArea.id }));
      expect(held.ok && held.booking.status).toBe('HELD');
      if (!held.ok) return;
      expect(held.booking.code).toBeNull();
      expect(held.booking.price).toBe(product.price + surchargeArea.surcharge);
      expect(await slotState(slot)).toEqual({ booked: 1, status: 'OPEN' });

      const result = await engine.confirm({
        idempotencyKey: key(),
        holdId: held.booking.id,
        draft: draft(user, slot, { areaId: surchargeArea.id }),
        expectedPrice: 1100,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.booking.id).toBe(held.booking.id);
      expect(result.booking.status).toBe('CONFIRMED');
      expect(result.booking.code).toMatch(/^SG-\d{4,}$/);
      expect(result.booking.holdExpiresAt).toBeNull();
      expect(await slotState(slot)).toEqual({ booked: 1, status: 'OPEN' });
      expect((await events(result.booking.id)).map((e) => e.to_status)).toEqual([
        'HELD',
        'CONFIRMED',
      ]);
    });

    it('creates exactly one booking for a repeated confirm', async () => {
      const user = await newCustomer();
      const slot = await newSlot(5);
      const request = { idempotencyKey: key(), draft: draft(user, slot) };
      const results = await Promise.all(Array.from({ length: 10 }, () => engine.confirm(request)));
      const ids = new Set(results.map((r) => (r.ok ? r.booking.id : null)));
      expect(ids.size).toBe(1);
      expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
      expect(await slotState(slot)).toEqual({ booked: 1, status: 'OPEN' });
    });

    it('refuses a changed price and keeps the hold', async () => {
      const user = await newCustomer();
      const slot = await newSlot(1);
      const held = await engine.placeHold(draft(user, slot));
      if (!held.ok) throw new Error(held.reason);
      const result = await engine.confirm({
        idempotencyKey: key(),
        holdId: held.booking.id,
        draft: draft(user, slot),
        expectedPrice: product.price - 1,
      });
      expect(result).toEqual({ ok: false, reason: 'PRICE_CHANGED', price: product.price });
      expect((await engine.getBooking(held.booking.id))!.status).toBe('HELD');
    });

    it('re-reserves when the hold timed out, and fails if the slot was taken', async () => {
      const [a, b] = await newCustomers(2);
      const slot = await newSlot(1);
      const held = await engine.placeHold(draft(a!, slot));
      if (!held.ok) throw new Error(held.reason);
      now = new Date(START.getTime() + 6 * 60_000);

      const again = await engine.confirm({
        idempotencyKey: key(),
        holdId: held.booking.id,
        draft: draft(a!, slot),
      });
      expect(again.ok).toBe(true);
      if (!again.ok) return;
      expect(again.booking.id).not.toBe(held.booking.id);
      expect((await engine.getBooking(held.booking.id))!.status).toBe('EXPIRED');
      expect(await slotState(slot)).toEqual({ booked: 1, status: 'FULL' });

      // Another customer's expired hold on the now-full slot cannot be confirmed.
      const slot2 = await newSlot(1);
      const heldB = await engine.placeHold(draft(b!, slot2));
      if (!heldB.ok) throw new Error(heldB.reason);
      now = new Date(now.getTime() + 6 * 60_000);
      expect(await engine.expireHolds()).toBeGreaterThanOrEqual(1); // earlier tests left holds
      expect((await engine.getBooking(heldB.booking.id))!.status).toBe('EXPIRED');
      expect(await engine.expireHolds()).toBe(0); // safe to run twice
      await book(a!, slot2);
      const late = await engine.confirm({
        idempotencyKey: key(),
        holdId: heldB.booking.id,
        draft: draft(b!, slot2),
      });
      expect(late).toEqual({ ok: false, reason: 'SLOT_UNAVAILABLE' });
    });

    it('replaces the previous hold and releases it explicitly', async () => {
      const user = await newCustomer();
      const [s1, s2] = [await newSlot(1), await newSlot(1)];
      const first = await engine.placeHold(draft(user, s1));
      const second = await engine.placeHold(draft(user, s2));
      if (!first.ok || !second.ok) throw new Error('hold refused');
      expect((await engine.getBooking(first.booking.id))!.status).toBe('EXPIRED');
      expect(await slotState(s1)).toEqual({ booked: 0, status: 'OPEN' });

      const released = await engine.releaseHold(second.booking.id, user);
      expect(released.ok).toBe(true);
      expect(await slotState(s2)).toEqual({ booked: 0, status: 'OPEN' });
    });

    it('applies the active and per-slot limits', async () => {
      const user = await newCustomer();
      const slot = await newSlot(5);
      await book(user, slot);
      const sameSlot = await engine.confirm({ idempotencyKey: key(), draft: draft(user, slot) });
      expect(sameSlot).toEqual({ ok: false, reason: 'SLOT_LIMIT' });

      await book(user, await newSlot(1));
      await book(user, await newSlot(1));
      expect(await engine.canStartBooking(user)).toEqual({ ok: false, reason: 'ACTIVE_LIMIT' });
      const fourth = await engine.confirm({
        idempotencyKey: key(),
        draft: draft(user, await newSlot(1)),
      });
      expect(fourth).toEqual({ ok: false, reason: 'ACTIVE_LIMIT' });
    });

    it('refuses inactive products, blocked users and slots past cut-off', async () => {
      const user = await newCustomer();
      const slot = await newSlot(1);
      expect(
        await engine.confirm({
          idempotencyKey: key(),
          draft: draft(user, slot, { productId: -1 }),
        }),
      ).toEqual({ ok: false, reason: 'PRODUCT_UNAVAILABLE' });

      const lateSlot = await newSlot(1);
      now = new Date((await startOf(lateSlot)) - 30 * 60_000);
      const late = await engine.confirm({ idempotencyKey: key(), draft: draft(user, lateSlot) });
      expect(late).toEqual({ ok: false, reason: 'PAST_CUTOFF' });

      await pool.query('UPDATE users SET blocked = true WHERE id = $1', [user]);
      now = START;
      expect(await engine.confirm({ idempotencyKey: key(), draft: draft(user, slot) })).toEqual({
        ok: false,
        reason: 'USER_BLOCKED',
      });
    });
  });

  describe('manual confirmation', () => {
    it('creates PENDING requests that can be accepted, rejected or expire', async () => {
      const manual = engineWith({ confirmationMode: 'manual' });
      const [a, b, c] = await newCustomers(3);
      const slot = await newSlot(3);
      const request = async (user: number) => {
        const result = await manual.confirm({ idempotencyKey: key(), draft: draft(user, slot) });
        if (!result.ok) throw new Error(result.reason);
        return result.booking;
      };

      const pa = await request(a!);
      expect(pa.status).toBe('PENDING');
      expect(pa.code).toMatch(/^SG-/);
      expect(pa.approvalExpiresAt).toEqual(new Date(START.getTime() + 30 * 60_000));
      const accepted = await manual.accept(pa.id, a!);
      expect(accepted.ok && accepted.booking.status).toBe('CONFIRMED');

      const pb = await request(b!);
      const rejected = await manual.reject(pb.id, a!, 'No tanker free');
      expect(rejected.ok && rejected.booking.cancelReason).toBe('No tanker free');

      const pc = await request(c!);
      now = new Date(START.getTime() + 31 * 60_000);
      expect(await manual.accept(pc.id, a!)).toEqual({ ok: false, reason: 'INVALID_STATE' });
      expect(await manual.expireApprovals()).toBe(1);
      expect((await manual.getBooking(pc.id))!.status).toBe('EXPIRED');
      expect(await slotState(slot)).toEqual({ booked: 1, status: 'OPEN' });
    });
  });

  describe('cancel and status changes', () => {
    it('cancels within policy and releases capacity', async () => {
      const [user, other] = await newCustomers(2);
      const slot = await newSlot(1);
      const booking = await book(user!, slot);
      expect(await slotState(slot)).toEqual({ booked: 1, status: 'FULL' });

      const notMine = await engine.cancel(booking.id, { kind: 'customer', userId: other! }, 'x');
      expect(notMine).toEqual({ ok: false, reason: 'NOT_OWNER' });

      now = new Date((await startOf(slot)) - 119 * 60_000);
      const late = await engine.cancel(booking.id, { kind: 'customer', userId: user! }, 'x');
      expect(late).toEqual({ ok: false, reason: 'CANCEL_WINDOW_CLOSED' });

      now = START;
      const result = await engine.cancel(
        booking.id,
        { kind: 'customer', userId: user! },
        'Plans changed',
      );
      expect(result.ok && result.booking.status).toBe('CANCELLED');
      expect(await slotState(slot)).toEqual({ booked: 0, status: 'OPEN' });
      const last = (await events(booking.id)).at(-1);
      expect(last).toMatchObject({ to_status: 'CANCELLED', reason: 'Plans changed' });
    });

    it('moves through delivery states and refuses illegal ones', async () => {
      const user = await newCustomer();
      const booking = await book(user, await newSlot(1));
      expect((await engine.updateStatus(booking.id, 'DISPATCHED', user)).ok).toBe(true);
      expect(await engine.cancel(booking.id, { kind: 'customer', userId: user }, 'x')).toEqual({
        ok: false,
        reason: 'INVALID_STATE',
      });
      expect((await engine.updateStatus(booking.id, 'DELIVERED', user)).ok).toBe(true);
      expect(await engine.updateStatus(booking.id, 'FAILED', user)).toEqual({
        ok: false,
        reason: 'INVALID_STATE',
      });
    });

    it('never reopens a disabled slot on release', async () => {
      const user = await newCustomer();
      const slot = await newSlot(1);
      const booking = await book(user, slot);
      await pool.query(`UPDATE slots SET status = 'DISABLED' WHERE id = $1`, [slot]);
      await engine.cancel(booking.id, { kind: 'admin', userId: user }, 'Day off');
      expect(await slotState(slot)).toEqual({ booked: 0, status: 'DISABLED' });
    });
  });

  describe('reschedule', () => {
    it('moves the same booking, keeps code and price, and records both slots', async () => {
      const user = await newCustomer();
      const [from, to] = [await newSlot(1), await newSlot(1)];
      const booking = await book(user, from);
      const result = await engine.reschedule(booking.id, to, { kind: 'customer', userId: user });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.booking).toMatchObject({
        id: booking.id,
        code: booking.code,
        price: booking.price,
        slotId: to,
        status: 'CONFIRMED',
        rescheduleCount: 1,
      });
      expect(await slotState(from)).toEqual({ booked: 0, status: 'OPEN' });
      expect(await slotState(to)).toEqual({ booked: 1, status: 'FULL' });
      expect((await events(booking.id)).at(-1)).toMatchObject({
        from_status: 'CONFIRMED',
        to_status: 'CONFIRMED',
        reason: 'rescheduled',
        metadata: { from_slot_id: from, to_slot_id: to, by: 'customer' },
      });
    });

    it('leaves the booking untouched when the new slot is full', async () => {
      const [user, other] = await newCustomers(2);
      const [from, to] = [await newSlot(1), await newSlot(1)];
      const booking = await book(user!, from);
      await book(other!, to);
      const result = await engine.reschedule(booking.id, to, { kind: 'customer', userId: user! });
      expect(result).toEqual({ ok: false, reason: 'SLOT_UNAVAILABLE' });
      expect((await engine.getBooking(booking.id))!.slotId).toBe(from);
      expect(await slotState(from)).toEqual({ booked: 1, status: 'FULL' });
    });

    it('enforces the reschedule limit and needs approval again in manual mode', async () => {
      const user = await newCustomer();
      const slots = [await newSlot(1), await newSlot(1), await newSlot(1), await newSlot(1)];
      const booking = await book(user, slots[0]!);
      const actor = { kind: 'customer', userId: user } as const;
      expect((await engine.reschedule(booking.id, slots[1]!, actor)).ok).toBe(true);

      const manual = engineWith({ confirmationMode: 'manual' });
      const second = await manual.reschedule(booking.id, slots[2]!, actor);
      expect(second.ok && second.booking.status).toBe('PENDING');
      expect(second.ok && second.booking.approvalExpiresAt).toBeInstanceOf(Date);

      expect(await manual.reschedule(booking.id, slots[3]!, actor)).toEqual({
        ok: false,
        reason: 'RESCHEDULE_LIMIT',
      });
    });
  });

  describe('jobs', () => {
    it('closes past slots', async () => {
      const slot = await newSlot(1, '2027-01-04');
      expect(await closePastSlots(pool, at('2027-01-04', '23:00'))).toBeGreaterThan(0);
      expect((await slotState(slot)).status).toBe('CLOSED');
    });
  });

  describe('concurrency', () => {
    it('500 parallel attempts on a capacity-3 slot make exactly 3 bookings', async () => {
      const users = await newCustomers(500);
      const slot = await newSlot(3);
      const results = await Promise.all(
        users.map((user) => engine.confirm({ idempotencyKey: key(), draft: draft(user, slot) })),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(3);
      expect(results.filter((r) => !r.ok && r.reason === 'SLOT_UNAVAILABLE')).toHaveLength(497);
      expect(await slotState(slot)).toEqual({ booked: 3, status: 'FULL' });
    });

    it('parallel holds never exceed capacity', async () => {
      const users = await newCustomers(100);
      const slot = await newSlot(3);
      const results = await Promise.all(users.map((user) => engine.placeHold(draft(user, slot))));
      expect(results.filter((r) => r.ok)).toHaveLength(3);
      expect(await slotState(slot)).toEqual({ booked: 3, status: 'FULL' });
    });

    it('random book, cancel and reschedule runs leave zero drift', async () => {
      const users = await newCustomers(40);
      const slots = await Promise.all(Array.from({ length: 6 }, () => newSlot(4)));
      let seedValue = 42;
      const random = (n: number) => {
        seedValue = (seedValue * 1_103_515_245 + 12_345) % 2 ** 31;
        return seedValue % n;
      };
      const bookingIds: number[] = [];

      const operation = async (user: number) => {
        const actor = { kind: 'customer', userId: user } as const;
        for (let step = 0; step < 8; step++) {
          const choice = random(4);
          const mine = (await engine.listCustomerBookings(user, { statuses: ['CONFIRMED'] })).map(
            (b) => b.id,
          );
          if (choice === 0 || mine.length === 0) {
            const result = await engine.confirm({
              idempotencyKey: key(),
              draft: draft(user, slots[random(slots.length)]!),
            });
            if (result.ok) bookingIds.push(result.booking.id);
          } else if (choice === 1) {
            await engine.cancel(mine[random(mine.length)]!, actor, 'random');
          } else if (choice === 2) {
            await engine.reschedule(
              mine[random(mine.length)]!,
              slots[random(slots.length)]!,
              actor,
            );
          } else {
            const held = await engine.placeHold(draft(user, slots[random(slots.length)]!));
            if (held.ok && random(2) === 0) await engine.releaseHold(held.booking.id, user);
          }
        }
      };
      await Promise.all(users.map(operation));

      expect(bookingIds.length).toBeGreaterThan(0);
      expect(await reconcile(pool)).toEqual([]);
    });

    it('reconciliation reports drift without fixing it', async () => {
      const slot = await newSlot(2);
      await pool.query('UPDATE slots SET booked_count = 1 WHERE id = $1', [slot]);
      const drift = await reconcile(pool);
      expect(drift).toContainEqual(
        expect.objectContaining({ slotId: slot, bookedCount: 1, actualCount: 0, problem: 'count' }),
      );
      expect((await slotState(slot)).booked).toBe(1);
      await pool.query('UPDATE slots SET booked_count = 0 WHERE id = $1', [slot]);
    });
  });
});
