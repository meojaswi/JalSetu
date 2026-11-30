/** Booking states (flow.md section 6.1). DRAFT lives only in conversation context (D-021). */
export const BOOKING_STATUSES = [
  'HELD',
  'PENDING',
  'CONFIRMED',
  'DISPATCHED',
  'DELIVERED',
  'FAILED',
  'CANCELLED',
  'REJECTED',
  'EXPIRED',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

const TRANSITIONS: Record<BookingStatus, readonly BookingStatus[]> = {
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

export function canTransition(from: BookingStatus, to: BookingStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** States whose booking occupies a unit of slot capacity. */
export const CAPACITY_STATUSES: readonly BookingStatus[] = [
  'HELD',
  'PENDING',
  'CONFIRMED',
  'DISPATCHED',
  'DELIVERED',
  'FAILED',
];

/** States that count toward the customer's active booking limit. */
export const ACTIVE_STATUSES: readonly BookingStatus[] = [
  'HELD',
  'PENDING',
  'CONFIRMED',
  'DISPATCHED',
];

export function usesCapacity(status: BookingStatus): boolean {
  return CAPACITY_STATUSES.includes(status);
}

export function isTerminal(status: BookingStatus): boolean {
  return TRANSITIONS[status].length === 0;
}

/** Column that records when a booking entered each state. */
export function timestampColumn(status: BookingStatus): string {
  return `${status.toLowerCase()}_at`;
}
