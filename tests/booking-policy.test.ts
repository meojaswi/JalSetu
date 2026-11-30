import { describe, expect, it } from 'vitest';
import {
  approvalExpiry,
  BOOKING_STATUSES,
  calculatePrice,
  cancelRefusal,
  canTransition,
  customerActions,
  policyFromConfig,
  rescheduleRefusal,
  slotTimingRefusal,
  usesCapacity,
  type BookingStatus,
} from '../src/booking/index.js';
import { addDays, dayOfWeek, localDate, localTime, zonedToUtc } from '../src/booking/time.js';
import { loadConfig } from '../src/config/load.js';

const policy = policyFromConfig(loadConfig('config/sample.yaml'));
// Monday 4 January 2027, 00:00 in India.
const midnight = new Date('2027-01-03T18:30:00Z');
const at = (date: string, time: string) => zonedToUtc(date, time, 'Asia/Kolkata');
const customer = { kind: 'customer', userId: 1 } as const;
const admin = { kind: 'admin', userId: 2 } as const;

describe('time', () => {
  it('converts local slot times to UTC', () => {
    expect(at('2027-01-04', '08:00').toISOString()).toBe('2027-01-04T02:30:00.000Z');
    expect(zonedToUtc('2027-07-01', '08:00', 'Europe/London').toISOString()).toBe(
      '2027-07-01T07:00:00.000Z',
    );
    expect(zonedToUtc('2027-01-01', '08:00', 'Europe/London').toISOString()).toBe(
      '2027-01-01T08:00:00.000Z',
    );
  });

  it('reads local date and time', () => {
    expect(localDate(midnight, 'Asia/Kolkata')).toBe('2027-01-04');
    expect(localDate(midnight, 'UTC')).toBe('2027-01-03');
    expect(localTime(midnight, 'Asia/Kolkata')).toBe('00:00');
  });

  it('does calendar arithmetic', () => {
    expect(addDays('2027-12-31', 1)).toBe('2028-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(dayOfWeek('2027-01-04')).toBe('mon');
    expect(dayOfWeek('2027-01-10')).toBe('sun');
  });
});

describe('booking state machine', () => {
  const allowed: Record<BookingStatus, BookingStatus[]> = {
    HELD: ['CONFIRMED', 'PENDING', 'EXPIRED'],
    PENDING: ['CONFIRMED', 'REJECTED', 'EXPIRED', 'CANCELLED'],
    CONFIRMED: ['PENDING', 'DISPATCHED', 'DELIVERED', 'FAILED', 'CANCELLED'],
    DISPATCHED: ['DELIVERED', 'FAILED', 'CANCELLED'],
    DELIVERED: [],
    FAILED: [],
    CANCELLED: [],
    REJECTED: [],
    EXPIRED: [],
  };

  // Every pair is checked, so any transition not in flow.md 6.1 is refused.
  for (const from of BOOKING_STATUSES) {
    for (const to of BOOKING_STATUSES) {
      const expected = allowed[from].includes(to);
      it(`${expected ? 'allows' : 'refuses'} ${from} -> ${to}`, () => {
        expect(canTransition(from, to)).toBe(expected);
      });
    }
  }

  it('knows which states use capacity', () => {
    expect(BOOKING_STATUSES.filter(usesCapacity)).toEqual([
      'HELD',
      'PENDING',
      'CONFIRMED',
      'DISPATCHED',
      'DELIVERED',
      'FAILED',
    ]);
  });
});

describe('slot timing rules', () => {
  const slot = (date: string, time: string) => ({ date, startsAt: at(date, time) });

  it('accepts a slot inside the window and before cut-off', () => {
    expect(slotTimingRefusal(slot('2027-01-05', '08:00'), policy, midnight)).toBeNull();
  });

  it('enforces the booking window of 7 days including today', () => {
    expect(slotTimingRefusal(slot('2027-01-10', '08:00'), policy, midnight)).toBeNull();
    expect(slotTimingRefusal(slot('2027-01-11', '08:00'), policy, midnight)).toBe('OUTSIDE_WINDOW');
    expect(slotTimingRefusal(slot('2027-01-03', '08:00'), policy, midnight)).toBe('OUTSIDE_WINDOW');
  });

  it('enforces the cut-off', () => {
    const now = at('2027-01-04', '07:00');
    expect(slotTimingRefusal(slot('2027-01-04', '08:00'), policy, now)).toBe('PAST_CUTOFF');
    expect(slotTimingRefusal(slot('2027-01-04', '08:01'), policy, now)).toBeNull();
  });

  it('applies same-day rules', () => {
    const noSameDay = { ...policy, sameDayAllowed: false };
    expect(slotTimingRefusal(slot('2027-01-04', '14:00'), noSameDay, midnight)).toBe(
      'SAME_DAY_NOT_ALLOWED',
    );
    const cutoff = { ...policy, sameDayCutoff: '10:00' };
    expect(
      slotTimingRefusal(slot('2027-01-04', '14:00'), cutoff, at('2027-01-04', '09:59')),
    ).toBeNull();
    expect(slotTimingRefusal(slot('2027-01-04', '14:00'), cutoff, at('2027-01-04', '10:00'))).toBe(
      'SAME_DAY_CUTOFF_PASSED',
    );
    expect(
      slotTimingRefusal(slot('2027-01-05', '14:00'), cutoff, at('2027-01-04', '11:00')),
    ).toBeNull();
  });
});

describe('cancel and reschedule policy', () => {
  const startsAt = at('2027-01-05', '10:00');
  const booking = (status: BookingStatus, rescheduleCount = 0) => ({
    status,
    startsAt,
    rescheduleCount,
    userId: 1,
  });

  it('lets a customer cancel until the window closes', () => {
    expect(cancelRefusal(booking('CONFIRMED'), customer, policy, at('2027-01-05', '08:00'))).toBe(
      null,
    );
    expect(cancelRefusal(booking('CONFIRMED'), customer, policy, at('2027-01-05', '08:01'))).toBe(
      'CANCEL_WINDOW_CLOSED',
    );
    expect(cancelRefusal(booking('PENDING'), customer, policy, at('2027-01-05', '09:59'))).toBe(
      null,
    );
    expect(cancelRefusal(booking('DISPATCHED'), customer, policy, midnight)).toBe('INVALID_STATE');
  });

  it('lets an admin cancel any open booking at any time', () => {
    const late = at('2027-01-05', '09:59');
    expect(cancelRefusal(booking('DISPATCHED'), admin, policy, late)).toBeNull();
    expect(cancelRefusal(booking('DELIVERED'), admin, policy, late)).toBe('INVALID_STATE');
  });

  it('limits reschedules by window and count', () => {
    expect(rescheduleRefusal(booking('CONFIRMED'), customer, policy, midnight)).toBeNull();
    expect(rescheduleRefusal(booking('CONFIRMED', 2), customer, policy, midnight)).toBe(
      'RESCHEDULE_LIMIT',
    );
    expect(
      rescheduleRefusal(booking('CONFIRMED'), customer, policy, at('2027-01-05', '08:30')),
    ).toBe('RESCHEDULE_WINDOW_CLOSED');
    expect(rescheduleRefusal(booking('CONFIRMED', 5), admin, policy, midnight)).toBeNull();
    expect(rescheduleRefusal(booking('HELD'), customer, policy, midnight)).toBe('INVALID_STATE');
  });

  it('lists only valid customer actions', () => {
    expect(customerActions(booking('CONFIRMED'), policy, midnight)).toEqual({
      cancel: true,
      reschedule: true,
    });
    expect(customerActions(booking('CONFIRMED', 2), policy, at('2027-01-05', '09:00'))).toEqual({
      cancel: false,
      reschedule: false,
    });
  });
});

describe('price and expiry', () => {
  it('adds the area surcharge to the product price', () => {
    expect(calculatePrice({ price: 900 }, { surcharge: 200 })).toBe(1100);
  });

  it('expires approval at the earlier of timeout and slot start', () => {
    const now = at('2027-01-04', '07:00');
    expect(approvalExpiry(policy, at('2027-01-04', '12:00'), now)).toEqual(
      at('2027-01-04', '07:30'),
    );
    expect(approvalExpiry(policy, at('2027-01-04', '07:10'), now)).toEqual(
      at('2027-01-04', '07:10'),
    );
  });
});
