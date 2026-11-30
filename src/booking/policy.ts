import type { ClientConfig, Day } from '../config/schema.js';
import type { BookingStatus } from './states.js';
import { addDays, addMinutes, localDate, localTime, type LocalDate } from './time.js';

/** The booking rules of one client, read from operator config (D-031). */
export interface BookingPolicy {
  timeZone: string;
  businessCode: string;
  slotTemplate: Partial<Record<Day, { start: string; end: string; capacity: number }[]>>;
  bookingWindowDays: number;
  cutoffMinutes: number;
  /** 0 turns holds off: capacity is taken only at confirmation. */
  holdMinutes: number;
  confirmationMode: 'auto' | 'manual';
  manualExpiryMinutes: number;
  cancelBeforeMinutes: number;
  rescheduleBeforeMinutes: number;
  maxReschedules: number;
  maxActivePerCustomer: number;
  maxPerCustomerPerSlot: number;
  sameDayAllowed: boolean;
  sameDayCutoff: string | undefined;
  paymentModes: readonly ('cash' | 'upi_on_delivery')[];
}

export function policyFromConfig(config: ClientConfig): BookingPolicy {
  const { slots, booking } = config;
  return {
    timeZone: config.business.timezone,
    businessCode: config.business.code,
    slotTemplate: slots.template,
    bookingWindowDays: slots.booking_window_days,
    cutoffMinutes: slots.cutoff_minutes,
    holdMinutes: slots.hold_minutes,
    confirmationMode: booking.confirmation_mode,
    manualExpiryMinutes: booking.manual_expiry_minutes,
    cancelBeforeMinutes: booking.cancel_before_minutes,
    rescheduleBeforeMinutes: booking.reschedule_before_minutes,
    maxReschedules: booking.max_reschedules,
    maxActivePerCustomer: booking.max_active_per_customer,
    maxPerCustomerPerSlot: booking.max_per_customer_per_slot,
    sameDayAllowed: booking.same_day_allowed,
    sameDayCutoff: booking.same_day_cutoff,
    paymentModes: config.payments.modes,
  };
}

/** Why the engine refused a request. The conversation layer maps each one to a message. */
export type Refusal =
  | 'NOT_FOUND'
  | 'NOT_OWNER'
  | 'INVALID_STATE'
  | 'SLOT_NOT_FOUND'
  | 'SLOT_UNAVAILABLE'
  | 'PAST_CUTOFF'
  | 'OUTSIDE_WINDOW'
  | 'SAME_DAY_NOT_ALLOWED'
  | 'SAME_DAY_CUTOFF_PASSED'
  | 'ACTIVE_LIMIT'
  | 'SLOT_LIMIT'
  | 'PRODUCT_UNAVAILABLE'
  | 'AREA_UNAVAILABLE'
  | 'PAYMENT_MODE_UNAVAILABLE'
  | 'USER_BLOCKED'
  | 'PRICE_CHANGED'
  | 'CANCEL_WINDOW_CLOSED'
  | 'RESCHEDULE_WINDOW_CLOSED'
  | 'RESCHEDULE_LIMIT'
  | 'SAME_SLOT';

/** Who asks. Admin actions skip customer policy windows but never capacity checks. */
export type Actor = { kind: 'customer'; userId: number } | { kind: 'admin'; userId: number };

/** The first and last local dates a customer may book. */
export function bookingWindow(
  policy: BookingPolicy,
  now: Date,
): { first: LocalDate; last: LocalDate } {
  const today = localDate(now, policy.timeZone);
  return { first: today, last: addDays(today, policy.bookingWindowDays - 1) };
}

/**
 * Date and time rules for taking a slot: booking window, cut-off and same-day rules.
 * Capacity and slot status are checked atomically by the reserve statement.
 */
export function slotTimingRefusal(
  slot: { date: LocalDate; startsAt: Date },
  policy: BookingPolicy,
  now: Date,
): Refusal | null {
  const { first, last } = bookingWindow(policy, now);
  if (slot.date < first || slot.date > last) return 'OUTSIDE_WINDOW';
  if (slot.date === first) {
    if (!policy.sameDayAllowed) return 'SAME_DAY_NOT_ALLOWED';
    if (policy.sameDayCutoff && localTime(now, policy.timeZone) >= policy.sameDayCutoff) {
      return 'SAME_DAY_CUTOFF_PASSED';
    }
  }
  if (addMinutes(slot.startsAt, -policy.cutoffMinutes) <= now) return 'PAST_CUTOFF';
  return null;
}

interface BookingTiming {
  status: BookingStatus;
  startsAt: Date;
  rescheduleCount: number;
}

/**
 * Customers may cancel a PENDING request at any time and a CONFIRMED booking until the
 * cancellation window closes. Admins may also cancel a DISPATCHED booking (flow.md 6.1).
 */
export function cancelRefusal(
  booking: BookingTiming,
  actor: Actor,
  policy: BookingPolicy,
  now: Date,
): Refusal | null {
  if (actor.kind === 'admin') {
    return ['PENDING', 'CONFIRMED', 'DISPATCHED'].includes(booking.status) ? null : 'INVALID_STATE';
  }
  if (booking.status === 'PENDING') return null;
  if (booking.status !== 'CONFIRMED') return 'INVALID_STATE';
  if (addMinutes(booking.startsAt, -policy.cancelBeforeMinutes) < now) {
    return 'CANCEL_WINDOW_CLOSED';
  }
  return null;
}

export function rescheduleRefusal(
  booking: BookingTiming,
  actor: Actor,
  policy: BookingPolicy,
  now: Date,
): Refusal | null {
  if (booking.status !== 'PENDING' && booking.status !== 'CONFIRMED') return 'INVALID_STATE';
  if (actor.kind === 'admin') return null;
  if (booking.rescheduleCount >= policy.maxReschedules) return 'RESCHEDULE_LIMIT';
  if (addMinutes(booking.startsAt, -policy.rescheduleBeforeMinutes) < now) {
    return 'RESCHEDULE_WINDOW_CLOSED';
  }
  return null;
}

/** Actions to offer under a customer's booking (flow.md 4.3). */
export function customerActions(
  booking: BookingTiming & { userId: number },
  policy: BookingPolicy,
  now: Date,
): { cancel: boolean; reschedule: boolean } {
  const actor: Actor = { kind: 'customer', userId: booking.userId };
  return {
    cancel: cancelRefusal(booking, actor, policy, now) === null,
    reschedule: rescheduleRefusal(booking, actor, policy, now) === null,
  };
}

/** Price in whole rupees: product price plus area surcharge (D-026). */
export function calculatePrice(product: { price: number }, area: { surcharge: number }): number {
  return product.price + area.surcharge;
}

/** When a manual-mode request expires: the earlier of the expiry time and slot start (D-043). */
export function approvalExpiry(policy: BookingPolicy, slotStartsAt: Date, now: Date): Date {
  const byTimeout = addMinutes(now, policy.manualExpiryMinutes);
  return byTimeout < slotStartsAt ? byTimeout : slotStartsAt;
}

export function formatBookingCode(policy: BookingPolicy, sequence: number | string): string {
  return `${policy.businessCode}-${sequence}`;
}
