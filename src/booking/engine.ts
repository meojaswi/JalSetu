import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { withTransaction } from '../db/pool.js';
import {
  approvalExpiry,
  calculatePrice,
  cancelRefusal,
  formatBookingCode,
  rescheduleRefusal,
  slotTimingRefusal,
  type Actor,
  type BookingPolicy,
  type Refusal,
} from './policy.js';
import {
  deliveryDayClosed,
  getSlot,
  releaseCapacity,
  reserveCapacity,
  SLOT_COLUMNS,
  toSlot,
  type Slot,
} from './slots.js';
import {
  ACTIVE_STATUSES,
  canTransition,
  timestampColumn,
  usesCapacity,
  type BookingStatus,
} from './states.js';
import { addMinutes } from './time.js';

export type PaymentMode = 'cash' | 'upi_on_delivery';

export interface Booking {
  id: number;
  code: string | null;
  userId: number;
  createdBy: number;
  slotId: number;
  productId: number;
  areaId: number;
  addressText: string | null;
  qtyLitres: number;
  price: number;
  status: BookingStatus;
  paymentMode: PaymentMode | null;
  cancelReason: string | null;
  rescheduleCount: number;
  idempotencyKey: string;
  isTest: boolean;
  holdExpiresAt: Date | null;
  approvalExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** What the customer chose. Lives in conversation context until it becomes a booking (D-021). */
export interface BookingDraft {
  userId: number;
  slotId: number;
  productId: number;
  areaId: number;
  addressText: string;
  paymentMode?: PaymentMode | null;
  /** The admin who booked on the customer's behalf. Defaults to the customer. */
  createdBy?: number;
  isTest?: boolean;
}

export interface ConfirmRequest {
  /** One key per confirmation attempt, carried by the Confirm button (flow.md section 5). */
  idempotencyKey: string;
  draft: BookingDraft;
  /** The hold placed when the summary was shown, if any. */
  holdId?: number;
  /** The price shown in the summary. A different current price is refused (D-026). */
  expectedPrice?: number;
}

export type BookingResult =
  | { ok: true; booking: Booking; replayed: boolean }
  | { ok: false; reason: Refusal; price?: number };

export type Clock = () => Date;
export type ApprovalExpired = (db: pg.PoolClient, booking: Booking) => Promise<void>;

/** Thrown inside a transaction to roll it back and return a refusal. */
class Refused extends Error {
  constructor(
    readonly reason: Refusal,
    readonly price?: number,
  ) {
    super(reason);
  }
}

const RETRYABLE = new Set(['40001', '40P01']); // serialization failure, deadlock

function toBooking(row: Record<string, unknown>): Booking {
  return {
    id: Number(row.id),
    code: row.code as string | null,
    userId: Number(row.user_id),
    createdBy: Number(row.created_by),
    slotId: Number(row.slot_id),
    productId: Number(row.product_id),
    areaId: Number(row.area_id),
    addressText: row.address_text as string | null,
    qtyLitres: row.qty_litres as number,
    price: row.price as number,
    status: row.status as BookingStatus,
    paymentMode: row.payment_mode as PaymentMode | null,
    cancelReason: row.cancel_reason as string | null,
    rescheduleCount: row.reschedule_count as number,
    idempotencyKey: row.idempotency_key as string,
    isTest: row.is_test as boolean,
    holdExpiresAt: row.hold_expires_at as Date | null,
    approvalExpiresAt: row.approval_expires_at as Date | null,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
  };
}

/**
 * Slots and bookings as a domain service. Each change writes a `booking_events` row.
 * Callers can enqueue notifications in the same transaction, including the expiry job.
 */
export class BookingEngine {
  constructor(
    private readonly db: pg.Pool | pg.PoolClient,
    readonly policy: BookingPolicy,
    private readonly clock: Clock = () => new Date(),
  ) {}

  // ---------------------------------------------------------------- reads

  async getBooking(id: number): Promise<Booking | null> {
    const { rows } = await this.db.query('SELECT * FROM bookings WHERE id = $1', [id]);
    return rows[0] ? toBooking(rows[0] as Record<string, unknown>) : null;
  }

  async getBookingByCode(code: string): Promise<Booking | null> {
    const { rows } = await this.db.query('SELECT * FROM bookings WHERE code = $1', [
      code.toUpperCase(),
    ]);
    return rows[0] ? toBooking(rows[0] as Record<string, unknown>) : null;
  }

  /** A customer's bookings, soonest slot first. */
  async listCustomerBookings(
    userId: number,
    options: { statuses?: readonly BookingStatus[] } = {},
  ): Promise<Booking[]> {
    const { rows } = await this.db.query(
      `SELECT b.* FROM bookings b JOIN slots s ON s.id = b.slot_id
       WHERE b.user_id = $1 AND ($2::text[] IS NULL OR b.status = ANY($2))
       ORDER BY s.starts_at, b.id`,
      [userId, options.statuses ?? null],
    );
    return rows.map((row) => toBooking(row as Record<string, unknown>));
  }

  /** Checked when the customer taps "Book Tanker" (flow.md 4.2). */
  async canStartBooking(userId: number): Promise<{ ok: true } | { ok: false; reason: Refusal }> {
    const { rows } = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM bookings WHERE user_id = $1 AND status = ANY($2)`,
      [userId, ACTIVE_STATUSES],
    );
    return (rows[0]?.n ?? 0) >= this.policy.maxActivePerCustomer
      ? { ok: false, reason: 'ACTIVE_LIMIT' }
      : { ok: true };
  }

  /** Current price for a product delivered to an area, or null if either is inactive. */
  async quote(productId: number, areaId: number): Promise<number | null> {
    const { rows } = await this.db.query<{ price: number; surcharge: number }>(
      `SELECT p.price, a.surcharge FROM products p, areas a
       WHERE p.id = $1 AND a.id = $2 AND p.active AND a.active`,
      [productId, areaId],
    );
    return rows[0] ? calculatePrice(rows[0], rows[0]) : null;
  }

  // ---------------------------------------------------------------- customer booking

  /**
   * Takes capacity for a few minutes while the customer reviews the summary (D-021).
   * A customer has at most one hold; a new one replaces the old.
   */
  async placeHold(draft: BookingDraft): Promise<BookingResult> {
    if (this.policy.holdMinutes === 0) throw new Error('holds are turned off for this client');
    return this.run(async (client, now) => {
      await lockUser(client, draft.userId);
      const { rows } = await client.query(
        `SELECT * FROM bookings WHERE user_id = $1 AND status = 'HELD' FOR UPDATE`,
        [draft.userId],
      );
      const previous = rows[0] ? toBooking(rows[0] as Record<string, unknown>) : null;
      await lockSlots(client, [draft.slotId, previous?.slotId]);
      if (previous) {
        await this.transition(client, previous, 'EXPIRED', now, { reason: 'replaced' });
      }

      const checked = await this.checkNewBooking(client, draft, now);
      if (!(await reserveCapacity(client, draft.slotId, this.policy, now))) {
        throw new Refused('SLOT_UNAVAILABLE');
      }
      const booking = await this.insertBooking(client, draft, checked, now, {
        status: 'HELD',
        idempotencyKey: `hold:${randomUUID()}`,
        holdExpiresAt: addMinutes(now, this.policy.holdMinutes),
      });
      return { ok: true, booking, replayed: false };
    });
  }

  /** Gives a hold back, for example when the customer taps Change or Cancel. */
  async releaseHold(bookingId: number, userId: number): Promise<BookingResult> {
    return this.run(async (client, now) => {
      await lockUser(client, userId);
      const booking = await lockBooking(client, bookingId);
      if (booking.userId !== userId) throw new Refused('NOT_OWNER');
      if (booking.status !== 'HELD') throw new Refused('INVALID_STATE');
      await lockSlots(client, [booking.slotId]);
      const released = await this.transition(client, booking, 'EXPIRED', now, {
        actorId: userId,
        reason: 'released',
      });
      return { ok: true, booking: released, replayed: false };
    });
  }

  /**
   * Turns a draft (and its hold, if any) into a booking: CONFIRMED in auto mode, PENDING in
   * manual mode. Repeating a request with the same idempotency key returns the same booking.
   */
  async confirm(request: ConfirmRequest): Promise<BookingResult> {
    const { draft, idempotencyKey } = request;
    return this.run(async (client, now) => {
      await lockUser(client, draft.userId);

      const existing = await client.query('SELECT * FROM bookings WHERE idempotency_key = $1', [
        idempotencyKey,
      ]);
      if (existing.rows[0]) {
        const booking = toBooking(existing.rows[0] as Record<string, unknown>);
        if (booking.userId !== draft.userId) throw new Refused('NOT_OWNER');
        return { ok: true, booking, replayed: true };
      }

      let hold: Booking | null = null;
      if (request.holdId !== undefined) {
        hold = await lockBooking(client, request.holdId);
        if (hold.userId !== draft.userId) throw new Refused('NOT_OWNER');
        if (hold.status !== 'HELD' && hold.status !== 'EXPIRED') throw new Refused('INVALID_STATE');
      }
      await lockSlots(client, [draft.slotId, hold?.slotId]);

      // A hold that timed out, or that no longer matches the draft, is given back first.
      const holdUsable =
        hold?.status === 'HELD' &&
        hold.holdExpiresAt !== null &&
        hold.holdExpiresAt > now &&
        hold.slotId === draft.slotId &&
        hold.productId === draft.productId &&
        hold.areaId === draft.areaId;
      if (hold?.status === 'HELD' && !holdUsable) {
        const timedOut = hold.holdExpiresAt === null || hold.holdExpiresAt <= now;
        await this.transition(client, hold, 'EXPIRED', now, {
          reason: timedOut ? 'hold_timeout' : 'replaced',
        });
      }

      const usableHold = holdUsable ? hold : null;
      const checked = await this.checkNewBooking(client, draft, now, usableHold?.id);
      if (request.expectedPrice !== undefined && request.expectedPrice !== checked.price) {
        throw new Refused('PRICE_CHANGED', checked.price);
      }

      const status: BookingStatus =
        this.policy.confirmationMode === 'auto' ? 'CONFIRMED' : 'PENDING';
      const approvalExpiresAt =
        status === 'PENDING' ? approvalExpiry(this.policy, checked.slot.startsAt, now) : null;

      if (usableHold) {
        const booking = await this.transition(client, usableHold, status, now, {
          actorId: draft.userId,
          set: {
            code: await nextBookingCode(client, this.policy),
            idempotency_key: idempotencyKey,
            price: checked.price,
            qty_litres: checked.litres,
            address_text: draft.addressText,
            payment_mode: draft.paymentMode ?? null,
            hold_expires_at: null,
            approval_expires_at: approvalExpiresAt,
          },
        });
        return { ok: true, booking, replayed: false };
      }

      if (!(await reserveCapacity(client, draft.slotId, this.policy, now))) {
        throw new Refused('SLOT_UNAVAILABLE');
      }
      const booking = await this.insertBooking(client, draft, checked, now, {
        status,
        idempotencyKey,
        code: await nextBookingCode(client, this.policy),
        approvalExpiresAt,
      });
      return { ok: true, booking, replayed: false };
    });
  }

  // ---------------------------------------------------------------- changes after booking

  /** Supplier accepts a manual-mode request. */
  async accept(bookingId: number, actorId: number): Promise<BookingResult> {
    return this.run(async (client, now) => {
      const booking = await lockBooking(client, bookingId);
      if (booking.status !== 'PENDING') throw new Refused('INVALID_STATE');
      if (booking.approvalExpiresAt && booking.approvalExpiresAt <= now) {
        throw new Refused('INVALID_STATE'); // the approval-expiry job will expire it
      }
      const accepted = await this.transition(client, booking, 'CONFIRMED', now, {
        actorId,
        set: { approval_expires_at: null },
      });
      return { ok: true, booking: accepted, replayed: false };
    });
  }

  /** Supplier rejects a manual-mode request; capacity is released. */
  async reject(bookingId: number, actorId: number, reason: string): Promise<BookingResult> {
    return this.run(async (client, now) => {
      const booking = await lockBooking(client, bookingId);
      if (booking.status !== 'PENDING') throw new Refused('INVALID_STATE');
      await lockSlots(client, [booking.slotId]);
      const rejected = await this.transition(client, booking, 'REJECTED', now, {
        actorId,
        reason,
        set: { cancel_reason: reason, approval_expires_at: null },
      });
      return { ok: true, booking: rejected, replayed: false };
    });
  }

  /** Cancels within policy (flow.md 4.4); the window is checked inside the transaction. */
  async cancel(bookingId: number, actor: Actor, reason: string): Promise<BookingResult> {
    return this.run(async (client, now) => {
      const booking = await this.lockForActor(client, bookingId, actor);
      const slot = (await getSlot(client, booking.slotId, true))!;
      const refusal = cancelRefusal(
        { ...booking, startsAt: slot.startsAt },
        actor,
        this.policy,
        now,
      );
      if (refusal) throw new Refused(refusal);
      const cancelled = await this.transition(client, booking, 'CANCELLED', now, {
        actorId: actor.userId,
        reason,
        metadata: { by: actor.kind },
        set: { cancel_reason: reason, approval_expires_at: null },
      });
      return { ok: true, booking: cancelled, replayed: false };
    });
  }

  /**
   * Moves the same booking to another slot (D-025): reserve new and release old in one
   * transaction. The code and price stay. In manual mode a customer's reschedule needs
   * acceptance again (D-027).
   */
  async reschedule(bookingId: number, newSlotId: number, actor: Actor): Promise<BookingResult> {
    return this.run(async (client, now) => {
      const booking = await this.lockForActor(client, bookingId, actor);
      if (booking.slotId === newSlotId) throw new Refused('SAME_SLOT');
      const slots = await lockSlots(client, [booking.slotId, newSlotId]);
      const oldSlot = slots.get(booking.slotId)!;
      const newSlot = slots.get(newSlotId);
      if (!newSlot) throw new Refused('SLOT_NOT_FOUND');
      if (await deliveryDayClosed(client, newSlot.date)) throw new Refused('SLOT_UNAVAILABLE');

      const refusal =
        rescheduleRefusal({ ...booking, startsAt: oldSlot.startsAt }, actor, this.policy, now) ??
        slotTimingRefusal(newSlot, this.policy, now);
      if (refusal) throw new Refused(refusal);
      if (actor.kind === 'customer') {
        await this.checkSlotLimit(client, booking.userId, newSlotId, booking.id);
      }

      if (!(await reserveCapacity(client, newSlotId, this.policy, now))) {
        throw new Refused('SLOT_UNAVAILABLE');
      }
      await releaseCapacity(client, booking.slotId);

      const needsApproval = this.policy.confirmationMode === 'manual' && actor.kind === 'customer';
      const status: BookingStatus = needsApproval ? 'PENDING' : booking.status;
      const set = {
        slot_id: newSlotId,
        reschedule_count: booking.rescheduleCount + 1,
        approval_expires_at:
          status === 'PENDING' ? approvalExpiry(this.policy, newSlot.startsAt, now) : null,
      };
      const options = {
        actorId: actor.userId,
        reason: 'rescheduled',
        metadata: { from_slot_id: booking.slotId, to_slot_id: newSlotId, by: actor.kind },
        set,
      };
      const moved =
        status === booking.status
          ? await this.recordInPlace(client, booking, now, options)
          : await this.transition(client, booking, status, now, options);
      return { ok: true, booking: moved, replayed: false };
    });
  }

  /** Delivery progress set by the supplier. */
  async updateStatus(
    bookingId: number,
    to: 'DISPATCHED' | 'DELIVERED' | 'FAILED',
    actorId: number,
    reason?: string,
  ): Promise<BookingResult> {
    return this.run(async (client, now) => {
      const booking = await lockBooking(client, bookingId);
      if (!canTransition(booking.status, to)) throw new Refused('INVALID_STATE');
      const updated = await this.transition(client, booking, to, now, {
        actorId,
        reason: reason ?? null,
      });
      return { ok: true, booking: updated, replayed: false };
    });
  }

  // ---------------------------------------------------------------- jobs

  /** HELD past its expiry becomes EXPIRED and gives capacity back. Returns how many. */
  async expireHolds(batchSize = 200): Promise<number> {
    return this.expireDue('HELD', 'hold_expires_at', 'hold_timeout', batchSize);
  }

  /** PENDING past its approval expiry becomes EXPIRED (D-043). Returns how many. */
  async expireApprovals(batchSize = 200, onExpired?: ApprovalExpired): Promise<number> {
    return this.expireDue(
      'PENDING',
      'approval_expires_at',
      'approval_timeout',
      batchSize,
      onExpired,
    );
  }

  private async expireDue(
    status: BookingStatus,
    column: 'hold_expires_at' | 'approval_expires_at',
    reason: string,
    batchSize: number,
    onExpired?: ApprovalExpired,
  ): Promise<number> {
    let total = 0;
    for (;;) {
      const count = await this.tx(async (client, now) => {
        // SKIP LOCKED: a booking being confirmed right now is left for the next run.
        const { rows } = await client.query(
          `SELECT * FROM bookings WHERE status = $1 AND ${column} <= $2
           ORDER BY id LIMIT $3 FOR UPDATE SKIP LOCKED`,
          [status, now, batchSize],
        );
        const due = rows.map((row) => toBooking(row as Record<string, unknown>));
        await lockSlots(
          client,
          due.map((b) => b.slotId),
        );
        for (const booking of due) {
          const expired = await this.transition(client, booking, 'EXPIRED', now, {
            reason,
            set: { [column]: null },
          });
          await onExpired?.(client, expired);
        }
        return due.length;
      });
      total += count;
      if (count < batchSize) return total;
    }
  }

  // ---------------------------------------------------------------- internals

  /** A transaction, retried on deadlock or serialization failure. */
  private async tx<T>(work: (client: pg.PoolClient, now: Date) => Promise<T>): Promise<T> {
    const db = this.db;
    if ('release' in db) {
      // A conversation turn owns the transaction. A refusal must only roll back this operation.
      await db.query('SAVEPOINT booking_operation');
      try {
        return await work(db, this.clock());
      } catch (error) {
        await db.query('ROLLBACK TO SAVEPOINT booking_operation');
        throw error;
      } finally {
        await db.query('RELEASE SAVEPOINT booking_operation');
      }
    }
    for (let attempt = 1; ; attempt++) {
      try {
        return await withTransaction(db, (client) => work(client, this.clock()));
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (attempt < 3 && code && RETRYABLE.has(code)) continue;
        throw error;
      }
    }
  }

  /** A transaction whose `Refused` errors roll back and become a refusal result. */
  private async run(
    work: (client: pg.PoolClient, now: Date) => Promise<BookingResult>,
  ): Promise<BookingResult> {
    try {
      return await this.tx(work);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return error.price === undefined
        ? { ok: false, reason: error.reason }
        : { ok: false, reason: error.reason, price: error.price };
    }
  }

  /** Locks the customer row first, then the booking, so lock order is always user, booking, slots. */
  private async lockForActor(
    client: pg.PoolClient,
    bookingId: number,
    actor: Actor,
  ): Promise<Booking> {
    const { rows } = await client.query<{ user_id: string }>(
      'SELECT user_id FROM bookings WHERE id = $1',
      [bookingId],
    );
    if (!rows[0]) throw new Refused('NOT_FOUND');
    const ownerId = Number(rows[0].user_id);
    if (actor.kind === 'customer' && ownerId !== actor.userId) throw new Refused('NOT_OWNER');
    await lockUser(client, ownerId, { allowBlocked: true });
    return lockBooking(client, bookingId);
  }

  /** Every rule for a new booking except capacity, which the reserve statement checks. */
  private async checkNewBooking(
    client: pg.PoolClient,
    draft: BookingDraft,
    now: Date,
    excludeBookingId?: number,
  ): Promise<{ slot: Slot; price: number; litres: number }> {
    const { rows: products } = await client.query<{ litres: number; price: number }>(
      'SELECT litres, price FROM products WHERE id = $1 AND active',
      [draft.productId],
    );
    const product = products[0];
    if (!product) throw new Refused('PRODUCT_UNAVAILABLE');

    const { rows: areas } = await client.query<{ surcharge: number }>(
      'SELECT surcharge FROM areas WHERE id = $1 AND active',
      [draft.areaId],
    );
    const area = areas[0];
    if (!area) throw new Refused('AREA_UNAVAILABLE');

    if (draft.paymentMode && !this.policy.paymentModes.includes(draft.paymentMode)) {
      throw new Refused('PAYMENT_MODE_UNAVAILABLE');
    }

    const slot = await getSlot(client, draft.slotId);
    if (!slot) throw new Refused('SLOT_NOT_FOUND');
    if (
      slot.status === 'DISABLED' ||
      slot.status === 'CLOSED' ||
      (await deliveryDayClosed(client, slot.date))
    ) {
      throw new Refused('SLOT_UNAVAILABLE');
    }
    const timing = slotTimingRefusal(slot, this.policy, now);
    if (timing) throw new Refused(timing);

    const { rows: active } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM bookings
       WHERE user_id = $1 AND status = ANY($2) AND id IS DISTINCT FROM $3`,
      [draft.userId, ACTIVE_STATUSES, excludeBookingId ?? null],
    );
    if ((active[0]?.n ?? 0) >= this.policy.maxActivePerCustomer) throw new Refused('ACTIVE_LIMIT');
    await this.checkSlotLimit(client, draft.userId, draft.slotId, excludeBookingId);

    return { slot, price: calculatePrice(product, area), litres: product.litres };
  }

  private async checkSlotLimit(
    client: pg.PoolClient,
    userId: number,
    slotId: number,
    excludeBookingId?: number,
  ): Promise<void> {
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM bookings
       WHERE user_id = $1 AND slot_id = $2 AND status = ANY($3) AND id IS DISTINCT FROM $4`,
      [userId, slotId, ACTIVE_STATUSES, excludeBookingId ?? null],
    );
    if ((rows[0]?.n ?? 0) >= this.policy.maxPerCustomerPerSlot) throw new Refused('SLOT_LIMIT');
  }

  private async insertBooking(
    client: pg.PoolClient,
    draft: BookingDraft,
    checked: { price: number; litres: number },
    now: Date,
    values: {
      status: BookingStatus;
      idempotencyKey: string;
      code?: string;
      holdExpiresAt?: Date;
      approvalExpiresAt?: Date | null;
    },
  ): Promise<Booking> {
    const { rows } = await client.query(
      `INSERT INTO bookings (code, user_id, created_by, slot_id, product_id, area_id, address_text,
         qty_litres, price, status, payment_mode, idempotency_key, is_test, hold_expires_at,
         approval_expires_at, created_at, updated_at, ${timestampColumn(values.status)})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $16, $16)
       RETURNING *`,
      [
        values.code ?? null,
        draft.userId,
        draft.createdBy ?? draft.userId,
        draft.slotId,
        draft.productId,
        draft.areaId,
        draft.addressText,
        checked.litres,
        checked.price,
        values.status,
        draft.paymentMode ?? null,
        values.idempotencyKey,
        draft.isTest ?? false,
        values.holdExpiresAt ?? null,
        values.approvalExpiresAt ?? null,
        now,
      ],
    );
    const booking = toBooking(rows[0] as Record<string, unknown>);
    const actorId = draft.createdBy ?? draft.userId;
    await insertEvent(client, booking.id, null, booking.status, now, { actorId });
    return booking;
  }

  /**
   * Moves a locked booking to another state, writes its event and releases capacity when
   * the new state no longer uses it. The caller must already hold the slot lock.
   */
  private async transition(
    client: pg.PoolClient,
    booking: Booking,
    to: BookingStatus,
    now: Date,
    options: EventOptions & { set?: Record<string, unknown> },
  ): Promise<Booking> {
    if (!canTransition(booking.status, to)) {
      throw new Error(`illegal booking transition ${booking.status} -> ${to}`);
    }
    if (usesCapacity(booking.status) && !usesCapacity(to)) {
      await releaseCapacity(client, booking.slotId);
    }
    const updated = await updateBooking(client, booking.id, now, {
      ...options.set,
      status: to,
      [timestampColumn(to)]: now,
    });
    await insertEvent(client, booking.id, booking.status, to, now, options);
    return updated;
  }

  /** A change that keeps the state, such as a reschedule in auto mode, still gets an event. */
  private async recordInPlace(
    client: pg.PoolClient,
    booking: Booking,
    now: Date,
    options: EventOptions & { set: Record<string, unknown> },
  ): Promise<Booking> {
    const updated = await updateBooking(client, booking.id, now, options.set);
    await insertEvent(client, booking.id, booking.status, booking.status, now, options);
    return updated;
  }
}

interface EventOptions {
  actorId?: number | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

async function insertEvent(
  client: pg.PoolClient,
  bookingId: number,
  from: BookingStatus | null,
  to: BookingStatus,
  now: Date,
  options: EventOptions,
): Promise<void> {
  await client.query(
    `INSERT INTO booking_events (booking_id, from_status, to_status, actor_user_id, reason,
       metadata, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      bookingId,
      from,
      to,
      options.actorId ?? null,
      options.reason ?? null,
      JSON.stringify(options.metadata ?? {}),
      now,
    ],
  );
}

const UPDATABLE = new Set([
  'status',
  'code',
  'idempotency_key',
  'slot_id',
  'price',
  'qty_litres',
  'address_text',
  'payment_mode',
  'cancel_reason',
  'reschedule_count',
  'hold_expires_at',
  'approval_expires_at',
  'held_at',
  'pending_at',
  'confirmed_at',
  'dispatched_at',
  'delivered_at',
  'failed_at',
  'cancelled_at',
  'rejected_at',
  'expired_at',
]);

async function updateBooking(
  client: pg.PoolClient,
  id: number,
  now: Date,
  values: Record<string, unknown>,
): Promise<Booking> {
  const columns = Object.keys(values);
  for (const column of columns) {
    if (!UPDATABLE.has(column)) throw new Error(`cannot update bookings.${column}`);
  }
  const assignments = columns.map((column, index) => `${column} = $${index + 3}`);
  const { rows } = await client.query(
    `UPDATE bookings SET ${[...assignments, 'updated_at = $2'].join(', ')}
     WHERE id = $1 RETURNING *`,
    [id, now, ...columns.map((column) => values[column])],
  );
  return toBooking(rows[0] as Record<string, unknown>);
}

async function lockUser(
  client: pg.PoolClient,
  userId: number,
  options: { allowBlocked?: boolean } = {},
): Promise<void> {
  const { rows } = await client.query<{ blocked: boolean }>(
    'SELECT blocked FROM users WHERE id = $1 FOR UPDATE',
    [userId],
  );
  if (!rows[0]) throw new Refused('NOT_FOUND');
  if (rows[0].blocked && !options.allowBlocked) throw new Refused('USER_BLOCKED');
}

async function lockBooking(client: pg.PoolClient, id: number): Promise<Booking> {
  const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [id]);
  if (!rows[0]) throw new Refused('NOT_FOUND');
  return toBooking(rows[0] as Record<string, unknown>);
}

/** Locks slot rows in ID order so that two transactions never wait on each other (D-020). */
async function lockSlots(
  client: pg.PoolClient,
  ids: (number | undefined)[],
): Promise<Map<number, Slot>> {
  const unique = [...new Set(ids.filter((id): id is number => id !== undefined))];
  const result = new Map<number, Slot>();
  if (unique.length === 0) return result;
  const { rows } = await client.query(
    `SELECT ${SLOT_COLUMNS} FROM slots s WHERE s.id = ANY($1::bigint[]) ORDER BY s.id FOR UPDATE`,
    [unique],
  );
  for (const row of rows) {
    const slot = toSlot(row as Record<string, unknown>);
    result.set(slot.id, slot);
  }
  return result;
}

async function nextBookingCode(client: pg.PoolClient, policy: BookingPolicy): Promise<string> {
  const { rows } = await client.query<{ n: string }>(`SELECT nextval('booking_code_seq') AS n`);
  return formatBookingCode(policy, rows[0]!.n);
}
