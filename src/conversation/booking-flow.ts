import type pg from 'pg';
import {
  ACTIVE_STATUSES,
  availableDates,
  availableSlots,
  bookingWindow,
  customerActions,
  getSlot,
  type Booking,
  type BookingDraft,
  type BookingEngine,
  type PaymentMode,
  type Refusal,
  type Slot,
} from '../booking/index.js';
import { addDays } from '../booking/time.js';
import type { ClientConfig, Language } from '../config/schema.js';
import { formatDate, formatLitres, formatRupees } from '../i18n/format.js';
import { t, type MessageKey } from '../i18n/index.js';
import type { CustomerReply } from './replies.js';
import { bookingReply, notifyBookingSuppliers } from '../notifications/booking.js';

export const bookingSteps = [
  'quantity',
  'address',
  'address_text',
  'area',
  'date',
  'slot',
  'payment',
  'summary',
  'change',
  'bookings',
  'past',
  'detail',
  'cancel_reason',
  'cancel_confirm',
  'move_date',
  'move_slot',
  'move_confirm',
] as const;
export type BookingStep = (typeof bookingSteps)[number];

export interface DraftContext {
  productId?: number;
  areaId?: number;
  addressText?: string;
  saveAddress?: boolean;
  allAddresses?: boolean;
  date?: string;
  slotId?: number;
  paymentMode?: PaymentMode;
  holdId?: number;
  price?: number;
  bookingId?: number;
  reason?: string;
  cancelOnly?: boolean;
  dateMode?: 'all' | 'alternatives';
  page?: number;
  offered?: string[];
}

export interface Flow {
  db: pg.PoolClient;
  engine: BookingEngine;
  config: ClientConfig;
  userId: number;
  testOwnerId?: number;
  language: Language;
  now: Date;
}

export interface ScreenOption {
  value: string;
  title: string;
  description?: string;
}

interface Screen {
  text: string;
  choices?: ScreenOption[];
  list?: boolean;
}

export interface BookingTurn {
  step: BookingStep | 'menu';
  data: DraftContext;
  notices?: CustomerReply[];
}

const reasonLabels = {
  not_needed: 'flow.reasonNotNeeded',
  wrong_details: 'flow.reasonWrongDetails',
  another_supplier: 'flow.reasonAnotherSupplier',
  other: 'flow.reasonOther',
} as const satisfies Record<string, MessageKey>;

const draftSteps = new Set<BookingStep>([
  'quantity',
  'address',
  'address_text',
  'area',
  'date',
  'slot',
  'payment',
  'summary',
  'change',
]);

export function isBookingStep(step: string): step is BookingStep {
  return bookingSteps.some((value) => value === step);
}

export function isDraft(step: string): boolean {
  return isBookingStep(step) && draftSteps.has(step);
}

function text(flow: Flow, key: MessageKey, params: Record<string, string | number> = {}): string {
  return t(flow.language, key, params);
}

function notice(
  flow: Flow,
  key: MessageKey,
  params: Record<string, string | number> = {},
): CustomerReply {
  return { type: 'text', text: text(flow, key, params) };
}

function option(flow: Flow, value: string, key: MessageKey): ScreenOption {
  return { value, title: text(flow, key) };
}

function withNotice(turn: BookingTurn, message: CustomerReply): BookingTurn {
  return { ...turn, notices: [message, ...(turn.notices ?? [])] };
}

function paymentLabel(flow: Flow, mode: PaymentMode): string {
  return text(flow, mode === 'cash' ? 'flow.cash' : 'flow.upi');
}

function when(flow: Flow, slot: Slot): string {
  return `${formatDate(slot.startsAt, flow.language, flow.engine.policy.timeZone)} · ${slot.startTime}–${slot.endTime}`;
}

export async function discardDraft(flow: Flow, data: DraftContext): Promise<void> {
  if (data.holdId !== undefined) await flow.engine.releaseHold(data.holdId, flow.userId);
}

export async function startBooking(flow: Flow): Promise<BookingTurn> {
  const result = await flow.engine.canStartBooking(flow.userId);
  return result.ok
    ? { step: 'quantity', data: {} }
    : withNotice({ step: 'bookings', data: {} }, notice(flow, 'flow.activeLimit'));
}

function paginate(
  flow: Flow,
  data: DraftContext,
  options: ScreenOption[],
  tail: ScreenOption[] = [],
): ScreenOption[] {
  const pageSize = 9 - tail.length;
  const offset = (data.page ?? 0) * pageSize;
  if (offset === 0 && options.length + tail.length <= 10) return [...options, ...tail];
  const page = options.slice(offset, offset + pageSize);
  if (offset + pageSize < options.length) {
    page.push(option(flow, `page:${(data.page ?? 0) + 1}`, 'flow.nextPage'));
  }
  return [...page, ...tail];
}

async function customerBooking(
  flow: Flow,
  id: number | undefined,
): Promise<{ booking: Booking; slot: Slot } | null> {
  if (id === undefined) return null;
  const booking = await flow.engine.getBooking(id);
  if (!booking || booking.userId !== flow.userId || !booking.code) return null;
  const slot = await getSlot(flow.db, booking.slotId);
  return slot ? { booking, slot } : null;
}

async function slotsFor(flow: Flow, date: string, data: DraftContext) {
  const slots = await availableSlots(flow.db, flow.engine.policy, date, flow.now);
  if (data.bookingId === undefined) return slots;
  const current = await customerBooking(flow, data.bookingId);
  return slots.filter(({ id }) => id !== current?.slot.id);
}

async function datesFor(flow: Flow, data: DraftContext): Promise<string[]> {
  const dates = await availableDates(flow.db, flow.engine.policy, flow.now);
  const alternatives: string[] = [];
  for (const date of dates) {
    if (data.dateMode === 'alternatives' && data.date && date <= data.date) continue;
    if (data.bookingId !== undefined && (await slotsFor(flow, date, data)).length === 0) continue;
    alternatives.push(date);
    if (data.dateMode === 'alternatives' && alternatives.length === 3) break;
  }
  return alternatives;
}

function dateOption(flow: Flow, date: string): ScreenOption {
  const { first } = bookingWindow(flow.engine.policy, flow.now);
  const label = formatDate(new Date(`${date}T12:00:00Z`), flow.language, 'UTC');
  if (date === first) return { ...option(flow, `date:${date}`, 'flow.today'), description: label };
  if (date === addDays(first, 1))
    return { ...option(flow, `date:${date}`, 'flow.tomorrow'), description: label };
  return { value: `date:${date}`, title: label };
}

async function dateScreen(flow: Flow, data: DraftContext): Promise<Screen> {
  if (!data.dateMode) {
    const { first, last } = bookingWindow(flow.engine.policy, flow.now);
    const tomorrow = addDays(first, 1);
    const choices = flow.engine.policy.sameDayAllowed ? [dateOption(flow, first)] : [];
    if (tomorrow <= last) choices.push(dateOption(flow, tomorrow));
    choices.push(option(flow, 'dates', 'flow.pickDate'));
    return { text: text(flow, 'flow.date'), choices };
  }
  const dates = await datesFor(flow, data);
  if (dates.length === 0) {
    return {
      text: text(flow, 'flow.noDates', { phone: flow.config.business.contact_phone }),
      choices: [
        ...(data.dateMode === 'alternatives' ? [option(flow, 'dates', 'flow.pickDate')] : []),
        option(flow, 'menu', 'menu.back'),
      ],
    };
  }
  return {
    text: text(flow, data.dateMode === 'alternatives' ? 'flow.noSlots' : 'flow.date'),
    choices: paginate(
      flow,
      data,
      dates.map((date) => dateOption(flow, date)),
      data.dateMode === 'alternatives' ? [option(flow, 'dates', 'flow.pickDate')] : [],
    ),
    list: true,
  };
}

async function historyScreen(
  flow: Flow,
  step: 'bookings' | 'past',
  data: DraftContext,
): Promise<Screen> {
  const past = step === 'past';
  const { rows } = await flow.db.query<{
    id: string;
    code: string;
    status: Booking['status'];
    starts_at: Date;
    reschedule_count: number;
  }>(
    `SELECT b.id, b.code, b.status, s.starts_at, b.reschedule_count
     FROM bookings b JOIN slots s ON s.id = b.slot_id
     WHERE b.user_id = $1 AND b.code IS NOT NULL AND
       (($2 AND (s.starts_at <= $3 OR NOT (b.status = ANY($4)))) OR
        (NOT $2 AND s.starts_at > $3 AND b.status = ANY($4)))
     ORDER BY CASE WHEN $2 THEN s.starts_at END DESC, s.starts_at, b.id
     LIMIT CASE WHEN $2 THEN 10 ELSE NULL END`,
    [flow.userId, past, flow.now, ACTIVE_STATUSES],
  );
  const choices = rows
    .filter(
      (row) =>
        !data.cancelOnly ||
        customerActions(
          {
            status: row.status,
            startsAt: row.starts_at,
            rescheduleCount: row.reschedule_count,
            userId: flow.userId,
          },
          flow.engine.policy,
          flow.now,
        ).cancel,
    )
    .map((row) => ({
      value: `booking:${row.id}`,
      title: row.code,
      description: `${formatDate(row.starts_at, flow.language, flow.engine.policy.timeZone)} · ${text(flow, `status.${row.status}`)}`,
    }));
  const tail = [option(flow, 'menu', 'menu.back')];
  if (!past && !data.cancelOnly) tail.unshift(option(flow, 'past', 'flow.past'));
  const label = choices.length
    ? past
      ? 'flow.past'
      : 'flow.upcoming'
    : past
      ? 'flow.noPast'
      : data.cancelOnly
        ? 'flow.noCancelable'
        : 'flow.noUpcoming';
  return { text: text(flow, label), choices: paginate(flow, data, choices, tail), list: true };
}

async function summaryScreen(flow: Flow, data: DraftContext): Promise<Screen | null> {
  const {
    rows: [selected],
  } = await flow.db.query<{ litres: number; area: string }>(
    'SELECT p.litres, a.name AS area FROM products p, areas a WHERE p.id = $1 AND a.id = $2',
    [data.productId, data.areaId],
  );
  const slot = data.slotId === undefined ? null : await getSlot(flow.db, data.slotId);
  if (!selected || !slot || !data.addressText || data.price === undefined || !data.paymentMode)
    return null;
  return {
    text: text(flow, 'flow.summary', {
      quantity: formatLitres(selected.litres),
      area: selected.area,
      address: data.addressText,
      when: when(flow, slot),
      price: formatRupees(data.price),
      payment: paymentLabel(flow, data.paymentMode),
    }),
    choices: [
      option(flow, 'confirm', 'common.confirm'),
      option(flow, 'change', 'common.change'),
      option(flow, 'abandon', 'common.cancel'),
    ],
  };
}

export async function bookingScreen(
  flow: Flow,
  step: BookingStep,
  data: DraftContext,
): Promise<Screen> {
  switch (step) {
    case 'quantity': {
      const { rows } = await flow.db.query<{ id: string; litres: number; price: number }>(
        'SELECT id, litres, price FROM products WHERE active ORDER BY litres, id',
      );
      const choices = rows.map(({ id, litres, price }) => ({
        value: `product:${id}`,
        title: formatLitres(litres),
        description: formatRupees(price),
      }));
      if (choices.length > 0 && choices.length <= 3) {
        return {
          text: [
            text(flow, 'flow.quantity'),
            ...choices.map((choice) =>
              text(flow, 'customer.priceRow', {
                quantity: choice.title,
                price: choice.description,
              }),
            ),
          ].join('\n'),
          choices,
        };
      }
      return choices.length
        ? { text: text(flow, 'flow.quantity'), choices: paginate(flow, data, choices), list: true }
        : { text: text(flow, 'customer.noPrices'), choices: [option(flow, 'menu', 'menu.back')] };
    }
    case 'address': {
      const { rows } = await flow.db.query<{
        id: string;
        text: string;
        label: string | null;
        area: string;
      }>(
        `SELECT d.id, d.text, d.label, a.name AS area FROM addresses d JOIN areas a ON a.id = d.area_id
         WHERE d.user_id = $1 AND a.active ORDER BY d.is_default DESC, d.id LIMIT 5`,
        [flow.userId],
      );
      const saved: ScreenOption[] = rows.map((address) => ({
        value: `address:${address.id}`,
        title: address.label ?? address.text.replace(/\s+/g, ' '),
        description: address.area,
      }));
      const primary = saved[0];
      const quick = primary && !data.allAddresses;
      const choices = quick ? [primary] : saved;
      if (quick && saved.length > 1)
        choices.push(option(flow, 'all_addresses', 'flow.otherAddresses'));
      choices.push(option(flow, 'new_address', 'flow.newAddress'));
      return {
        text: quick
          ? `${text(flow, 'flow.address')}\n${rows[0]?.text ?? primary.title}`
          : text(flow, 'flow.address'),
        choices,
      };
    }
    case 'address_text':
      return { text: text(flow, 'flow.addressText') };
    case 'area': {
      const { rows } = await flow.db.query<{ id: string; name: string }>(
        'SELECT id, name FROM areas WHERE active ORDER BY name, id',
      );
      return {
        text: text(flow, 'flow.area'),
        list: true,
        choices: paginate(
          flow,
          data,
          rows.map(({ id, name }) => ({ value: `area:${id}`, title: name })),
          [option(flow, 'other_area', 'flow.otherArea')],
        ),
      };
    }
    case 'date':
    case 'move_date':
      return dateScreen(flow, data);
    case 'slot':
    case 'move_slot': {
      const slots = data.date ? await slotsFor(flow, data.date, data) : [];
      if (!slots.length) return dateScreen(flow, { ...data, dateMode: 'alternatives' });
      const choices = slots.map((slot) => ({
        value: `slot:${slot.id}`,
        title: `${slot.startTime}–${slot.endTime}`,
        description: text(flow, 'flow.remaining', { count: slot.remaining }),
      }));
      return { text: text(flow, 'flow.slot'), choices: paginate(flow, data, choices), list: true };
    }
    case 'payment':
      return {
        text: text(flow, 'flow.payment'),
        choices: [...new Set(flow.config.payments.modes)].map((mode) => ({
          value: mode,
          title: paymentLabel(flow, mode),
        })),
      };
    case 'summary': {
      const screen = await summaryScreen(flow, data);
      if (screen) return screen;
      break;
    }
    case 'change':
      return {
        text: text(flow, 'flow.change'),
        choices: [
          option(flow, 'quantity', 'flow.changeQuantity'),
          option(flow, 'address', 'flow.changeAddress'),
          option(flow, 'date', 'flow.changeDate'),
        ],
      };
    case 'bookings':
    case 'past':
      return historyScreen(flow, step, data);
    case 'detail':
    case 'cancel_reason':
    case 'cancel_confirm':
    case 'move_confirm': {
      const owned = await customerBooking(flow, data.bookingId);
      if (!owned) break;
      const { booking, slot } = owned;
      const code = booking.code ?? '';
      if (step === 'detail') {
        const actions = customerActions(
          { ...booking, startsAt: slot.startsAt },
          flow.engine.policy,
          flow.now,
        );
        const choices = [
          option(flow, 'contact', 'flow.contact'),
          option(flow, 'bookings', 'menu.myBookings'),
        ];
        if (actions.cancel) choices.unshift(option(flow, 'cancel_booking', 'common.cancel'));
        if (actions.reschedule) choices.unshift(option(flow, 'reschedule', 'flow.reschedule'));
        return {
          text: text(flow, 'flow.bookingDetail', {
            code,
            status: text(flow, `status.${booking.status}`),
            quantity: formatLitres(booking.qtyLitres),
            when: when(flow, slot),
            address: booking.addressText ?? '',
            price: formatRupees(booking.price),
          }),
          choices,
        };
      }
      if (step === 'cancel_reason') {
        return {
          text: text(flow, 'flow.cancelReason'),
          choices: Object.entries(reasonLabels).map(([value, label]) => option(flow, value, label)),
        };
      }
      if (step === 'cancel_confirm') {
        return {
          text: text(flow, 'flow.confirmCancel', { code }),
          choices: [
            option(flow, 'confirm', 'common.confirm'),
            option(flow, 'detail', 'menu.myBookings'),
          ],
        };
      }
      const next = data.slotId === undefined ? null : await getSlot(flow.db, data.slotId);
      if (next) {
        const summary = text(flow, 'flow.moveSummary', {
          code,
          old: when(flow, slot),
          next: when(flow, next),
        });
        return {
          text:
            flow.engine.policy.confirmationMode === 'manual'
              ? `${summary}\n\n${text(flow, 'flow.moveApproval')}`
              : summary,
          choices: [
            option(flow, 'confirm', 'common.confirm'),
            option(flow, 'detail', 'common.cancel'),
          ],
        };
      }
      break;
    }
  }
  return { text: text(flow, 'flow.bookingMissing'), choices: [option(flow, 'menu', 'menu.back')] };
}

function toDraft(flow: Flow, data: DraftContext): BookingDraft | null {
  if (!data.productId || !data.areaId || !data.slotId || !data.addressText) return null;
  return {
    userId: flow.userId,
    ...(flow.testOwnerId === undefined ? {} : { isTest: true, createdBy: flow.testOwnerId }),
    productId: data.productId,
    areaId: data.areaId,
    slotId: data.slotId,
    addressText: data.addressText,
    paymentMode: data.paymentMode ?? null,
  };
}

function withoutSlot(data: DraftContext): DraftContext {
  const next = { ...data, page: 0 };
  delete next.slotId;
  delete next.holdId;
  delete next.price;
  return next;
}

async function recoverBooking(
  flow: Flow,
  data: DraftContext,
  reason: Refusal,
): Promise<BookingTurn> {
  await discardDraft(flow, data);
  if (reason === 'ACTIVE_LIMIT')
    return withNotice({ step: 'bookings', data: {} }, notice(flow, 'flow.activeLimit'));
  if (reason === 'PRODUCT_UNAVAILABLE')
    return withNotice({ step: 'quantity', data: {} }, notice(flow, 'customer.noPrices'));
  if (reason === 'AREA_UNAVAILABLE') {
    return withNotice({ step: 'area', data: withoutSlot(data) }, notice(flow, 'customer.noAreas'));
  }
  const step = data.bookingId === undefined ? 'slot' : 'move_slot';
  return withNotice(
    { step, data: withoutSlot(data) },
    notice(flow, reason === 'SLOT_LIMIT' ? 'flow.slotLimit' : 'flow.slotLost'),
  );
}

async function saveAddress(flow: Flow, draft: BookingDraft): Promise<void> {
  await flow.db.query(
    `INSERT INTO addresses (user_id, text, area_id, is_default)
     SELECT $1, $2, $3, NOT EXISTS (SELECT 1 FROM addresses WHERE user_id = $1 AND is_default)
     WHERE (SELECT count(*) FROM addresses WHERE user_id = $1) < 5
       AND NOT EXISTS (SELECT 1 FROM addresses WHERE user_id = $1 AND text = $2 AND area_id = $3)`,
    [flow.userId, draft.addressText, draft.areaId],
  );
}

async function confirmBooking(
  flow: Flow,
  data: DraftContext,
  flowId: string,
): Promise<BookingTurn> {
  const draft = toDraft(flow, data);
  if (!draft || data.price === undefined) return { step: 'quantity', data: {} };
  const result = await flow.engine.confirm({
    draft,
    idempotencyKey: `customer:${flowId}`,
    expectedPrice: data.price,
    ...(data.holdId === undefined ? {} : { holdId: data.holdId }),
  });
  if (!result.ok) {
    if (result.reason === 'PRICE_CHANGED' && result.price !== undefined) {
      return withNotice(
        { step: 'summary', data: { ...data, price: result.price } },
        notice(flow, 'flow.priceChanged'),
      );
    }
    return recoverBooking(flow, data, result.reason);
  }
  if (data.saveAddress) await saveAddress(flow, draft);
  const slot = (await getSlot(flow.db, draft.slotId))!;
  const booking = result.booking;
  await notifyBookingSuppliers(flow.db, flow.config, booking, slot, 'new');
  const reply = notice(flow, booking.status === 'PENDING' ? 'flow.pending' : 'flow.confirmed', {
    code: booking.code ?? '',
    when: when(flow, slot),
    price: formatRupees(booking.price),
  });
  const {
    rows: [copy],
  } = await flow.db.query<{ value: ClientConfig['bot_copy'] }>(
    "SELECT value FROM settings WHERE key = 'bot_copy'",
  );
  const messages = (copy?.value ?? flow.config.bot_copy)[flow.language];
  const policy = messages?.cancellation_policy
    ? { type: 'text' as const, text: messages.cancellation_policy }
    : notice(flow, 'flow.cancelPolicy', { minutes: flow.engine.policy.cancelBeforeMinutes });
  return {
    step: 'menu',
    data: {},
    notices: [
      await bookingReply(flow.db, flow.config, flow.language, booking, slot, 'new', reply),
      policy,
      ...(messages?.confirmation_note
        ? [{ type: 'text' as const, text: messages.confirmation_note }]
        : []),
    ],
  };
}

async function selectSlot(flow: Flow, data: DraftContext, slotId: number): Promise<BookingTurn> {
  const selected = { ...data, slotId, page: 0 };
  if (data.bookingId !== undefined) return { step: 'move_confirm', data: selected };
  const draft = toDraft(flow, selected);
  if (!draft) return { step: 'quantity', data: {} };
  if (flow.engine.policy.holdMinutes > 0) {
    const result = await flow.engine.placeHold(draft);
    if (!result.ok) return recoverBooking(flow, data, result.reason);
    selected.holdId = result.booking.id;
    selected.price = result.booking.price;
  } else {
    const price = await flow.engine.quote(draft.productId, draft.areaId);
    if (price === null) return recoverBooking(flow, data, 'PRODUCT_UNAVAILABLE');
    selected.price = price;
  }
  const modes = [...new Set(flow.config.payments.modes)];
  if (selected.paymentMode && modes.includes(selected.paymentMode))
    return { step: 'summary', data: selected };
  if (modes.length === 1 && modes[0])
    return { step: 'summary', data: { ...selected, paymentMode: modes[0] } };
  return { step: 'payment', data: selected };
}

async function changeBooking(
  flow: Flow,
  step: 'cancel_confirm' | 'move_confirm',
  data: DraftContext,
): Promise<BookingTurn> {
  if (!data.bookingId) return { step: 'bookings', data: {} };
  const actor = { kind: 'customer' as const, userId: flow.userId };
  const result =
    step === 'cancel_confirm'
      ? await flow.engine.cancel(data.bookingId, actor, data.reason ?? 'other')
      : await flow.engine.reschedule(data.bookingId, data.slotId ?? 0, actor);
  if (!result.ok) {
    if (
      step === 'move_confirm' &&
      [
        'SLOT_UNAVAILABLE',
        'SLOT_NOT_FOUND',
        'PAST_CUTOFF',
        'SLOT_LIMIT',
        'OUTSIDE_WINDOW',
        'SAME_DAY_NOT_ALLOWED',
        'SAME_DAY_CUTOFF_PASSED',
      ].includes(result.reason)
    ) {
      return recoverBooking(flow, data, result.reason);
    }
    return withNotice(
      { step: 'detail', data: { bookingId: data.bookingId } },
      notice(flow, 'flow.policyRefusal', { phone: flow.config.business.contact_phone }),
    );
  }
  const booking = result.booking;
  const slot = (await getSlot(flow.db, booking.slotId))!;
  const event = step === 'cancel_confirm' ? 'cancelled' : 'moved';
  await notifyBookingSuppliers(flow.db, flow.config, booking, slot, event);
  const key =
    step === 'cancel_confirm'
      ? 'flow.cancelled'
      : booking.status === 'PENDING'
        ? 'flow.movedPending'
        : 'flow.moved';
  return withNotice(
    { step: 'detail', data: { bookingId: booking.id } },
    await bookingReply(
      flow.db,
      flow.config,
      flow.language,
      booking,
      slot,
      event,
      notice(flow, key, { code: booking.code ?? '', when: when(flow, slot) }),
    ),
  );
}

export async function advanceBooking(
  flow: Flow,
  step: BookingStep,
  data: DraftContext,
  value: string,
  flowId: string,
): Promise<BookingTurn> {
  const [kind, id] = value.split(':');
  if (kind === 'page' && id) return { step, data: { ...data, page: Number(id) } };
  if (value === 'menu' || value === 'abandon') {
    await discardDraft(flow, data);
    const turn = { step: 'menu', data: {} } as const;
    return value === 'abandon' ? withNotice(turn, notice(flow, 'flow.cancelDraft')) : turn;
  }
  const next = { ...data, page: 0 };
  if (value === 'dates') {
    return {
      step: data.bookingId === undefined ? 'date' : 'move_date',
      data: { ...next, dateMode: 'all' },
    };
  }
  if (kind === 'date' && id) {
    return {
      step: data.bookingId === undefined ? 'slot' : 'move_slot',
      data: { ...withoutSlot(data), date: id },
    };
  }
  if (kind === 'slot' && id) return selectSlot(flow, next, Number(id));
  if (value === 'bookings') return { step: 'bookings', data: {} };
  if (value === 'past') return { step: 'past', data: {} };
  if (kind === 'booking' && id)
    return {
      step: data.cancelOnly ? 'cancel_reason' : 'detail',
      data: { bookingId: Number(id) },
    };
  if (value === 'contact')
    return withNotice(
      { step, data },
      notice(flow, 'menu.contact', {
        business: flow.config.business.name,
        phone: flow.config.business.contact_phone,
      }),
    );
  switch (step) {
    case 'quantity':
      if (kind === 'product' && id)
        return {
          step: data.addressText && data.areaId ? 'date' : 'address',
          data: { ...next, productId: Number(id) },
        };
      break;
    case 'address':
      if (value === 'all_addresses')
        return { step: 'address', data: { ...next, allAddresses: true } };
      if (value === 'new_address') return { step: 'address_text', data: next };
      if (kind === 'address' && id) {
        const {
          rows: [address],
        } = await flow.db.query<{ text: string; area_id: string }>(
          `SELECT d.text, d.area_id FROM addresses d JOIN areas a ON a.id = d.area_id
           WHERE d.id = $1 AND d.user_id = $2 AND a.active`,
          [id, flow.userId],
        );
        if (address)
          return {
            step: 'date',
            data: {
              ...next,
              addressText: address.text,
              areaId: Number(address.area_id),
              saveAddress: false,
            },
          };
      }
      break;
    case 'area':
      if (value === 'other_area')
        return withNotice(
          { step, data },
          notice(flow, 'flow.areaUnavailable', {
            phone: flow.config.business.contact_phone,
          }),
        );
      if (kind === 'area' && id) return { step: 'date', data: { ...next, areaId: Number(id) } };
      break;
    case 'payment':
      if (value === 'cash' || value === 'upi_on_delivery')
        return {
          step: 'summary',
          data: { ...next, paymentMode: value },
        };
      break;
    case 'summary':
      if (value === 'confirm') return confirmBooking(flow, data, flowId);
      if (value === 'change') {
        await discardDraft(flow, data);
        return { step: 'change', data: withoutSlot(data) };
      }
      break;
    case 'change':
      if (value === 'quantity' || value === 'address' || value === 'date') {
        delete next.dateMode;
        return { step: value, data: next };
      }
      break;
    case 'detail':
      if (value === 'cancel_booking') return { step: 'cancel_reason', data };
      if (value === 'reschedule') return { step: 'move_date', data };
      break;
    case 'cancel_reason':
      if (Object.hasOwn(reasonLabels, value))
        return { step: 'cancel_confirm', data: { ...next, reason: value } };
      break;
    case 'cancel_confirm':
    case 'move_confirm':
      if (value === 'confirm') return changeBooking(flow, step, data);
      if (value === 'detail' && data.bookingId)
        return { step: 'detail', data: { bookingId: data.bookingId } };
      break;
  }
  return withNotice({ step, data }, notice(flow, 'common.expiredOption'));
}
