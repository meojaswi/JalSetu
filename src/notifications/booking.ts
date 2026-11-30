import type pg from 'pg';
import { getSlot, type Booking, type Slot } from '../booking/index.js';
import type { ClientConfig, Language } from '../config/schema.js';
import type { CustomerReply } from '../conversation/replies.js';
import { formatDate, formatLitres, formatRupees } from '../i18n/format.js';
import { t } from '../i18n/index.js';
import {
  enqueueReply,
  fallback,
  queueForSuppliers,
  recipientLanguage,
  templateLanguage,
  type QueuedReply,
} from './outbox.js';

export function slotWindow(slot: Pick<Slot, 'startTime' | 'endTime'>): string {
  return slot.startTime + '–' + slot.endTime;
}

export function slotLabel(config: ClientConfig, language: Language, slot: Slot): string {
  return formatDate(slot.startsAt, language, config.business.timezone) + ' · ' + slotWindow(slot);
}

type BookingEvent = 'new' | 'moved' | 'cancelled';

export async function bookingReply(
  db: pg.PoolClient,
  config: ClientConfig,
  language: Language,
  booking: Booking,
  slot: Slot,
  event: BookingEvent,
  reply: CustomerReply,
): Promise<CustomerReply> {
  if (booking.isTest || !booking.code) return reply;
  const code = booking.code;
  let name: string;
  let parameters: string[];
  if (event === 'new' && booking.status !== 'PENDING') {
    const { rows } = await db.query<{ name: string | null }>('SELECT name FROM users WHERE id=$1', [
      booking.userId,
    ]);
    name = 'booking_confirmed';
    parameters = [
      rows[0]?.name ?? 'Customer',
      code,
      formatLitres(booking.qtyLitres),
      slot.date,
      slotWindow(slot),
      formatRupees(booking.price),
    ];
  } else if (event === 'new') {
    name = 'booking_pending';
    parameters = [code, slot.date, slotWindow(slot)];
  } else if (event === 'moved') {
    name = booking.status === 'PENDING' ? 'reschedule_pending' : 'reschedule_confirmed';
    parameters = [code, slot.date, slotWindow(slot)];
  } else {
    name = 'booking_cancelled_by_customer';
    parameters = [code];
  }
  return {
    ...reply,
    notification: {
      notificationKey: 'booking:' + booking.id + ':' + event + ':' + booking.rescheduleCount,
      fallback: fallback(config, language, name, parameters),
      delivery: { bookingId: booking.id, critical: true },
    },
  };
}

export async function notifyBookingSuppliers(
  db: pg.PoolClient,
  config: ClientConfig,
  booking: Booking,
  slot: Slot,
  event: BookingEvent,
): Promise<void> {
  if (booking.isTest || !booking.code) return;
  const code = booking.code;
  let contact: { name: string | null; area: string } | undefined;
  if (event === 'new') {
    const { rows } = await db.query<{ name: string | null; area: string }>(
      'SELECT u.name,a.name AS area FROM users u CROSS JOIN areas a WHERE u.id=$1 AND a.id=$2',
      [booking.userId, booking.areaId],
    );
    contact = rows[0];
  }
  const name =
    event === 'new'
      ? 'supplier_new_booking'
      : event === 'moved'
        ? 'supplier_booking_rescheduled'
        : 'supplier_booking_cancelled';
  await queueForSuppliers(
    db,
    config,
    'booking:' + booking.id + ':' + event + ':' + booking.rescheduleCount,
    (language) => {
      const when = slotLabel(config, language, slot);
      const status = t(language, `status.${booking.status}`);
      const approvedLanguage = templateLanguage(config, language);
      const parameters =
        event === 'new'
          ? [
              code,
              contact?.name ?? 'Customer',
              formatLitres(booking.qtyLitres),
              contact?.area ?? '—',
              slot.date + ' · ' + slotWindow(slot),
            ]
          : [
              code,
              t(approvedLanguage, `status.${booking.status}`),
              slot.date + ' · ' + slotWindow(slot),
            ];
      return {
        reply: { type: 'text', text: t(language, 'supplier.bookingEvent', { code, status, when }) },
        fallback: fallback(config, language, name, parameters),
        delivery: { bookingId: booking.id, critical: true },
        essential: true,
      };
    },
    booking.userId,
  );
}

function statusTemplate(
  booking: Booking,
  code: string,
  slot: Slot,
  reason: string,
): [string, string[]] | null {
  switch (booking.status) {
    case 'CONFIRMED':
      return ['booking_accepted', [code, slot.date, slotWindow(slot)]];
    case 'REJECTED':
      return ['booking_rejected', [code, reason]];
    case 'CANCELLED':
      return ['booking_cancelled_by_supplier', [code, reason]];
    case 'DISPATCHED':
      return ['out_for_delivery', [code, slotWindow(slot)]];
    case 'DELIVERED':
      return ['delivered', [code, formatLitres(booking.qtyLitres), formatRupees(booking.price)]];
    case 'FAILED':
      return ['delivery_failed', [code, reason]];
    case 'EXPIRED':
      return ['booking_expired', [code]];
    default:
      return null;
  }
}

/** Queues the customer notification inside the transaction that changes the booking. */
export async function notifyBookingStatus(
  db: pg.PoolClient,
  config: ClientConfig,
  booking: Booking,
  reason = '',
): Promise<void> {
  if (booking.isTest || !booking.code) return;
  const code = booking.code;
  const {
    rows: [user],
  } = await db.query<{ language: string | null }>(
    'SELECT language FROM users WHERE id=$1 AND phone IS NOT NULL',
    [booking.userId],
  );
  const slot = await getSlot(db, booking.slotId);
  if (!user || !slot) return;
  const template = statusTemplate(booking, code, slot, reason);
  if (!template) return;
  const [name, parameters] = template;
  const language = recipientLanguage(config, user.language);
  const status = t(language, `status.${booking.status}`);
  const date = slot.date + ' · ' + slotWindow(slot);
  const text =
    booking.status === 'EXPIRED'
      ? t(language, 'notification.expired', { code })
      : t(language, 'admin.notify', { code, status, date }) +
        (reason ? '\n' + t(language, 'admin.notifyReason', { reason }) : '');
  const message: QueuedReply = {
    reply: { type: 'text', text },
    fallback: fallback(config, language, name, parameters),
    delivery: { bookingId: booking.id, critical: true },
    essential: true,
  };
  await enqueueReply(
    db,
    booking.userId,
    'booking-status:' + booking.id + ':' + booking.status + ':' + booking.rescheduleCount,
    message,
    booking.userId,
  );
}
