import type { Booking, BookingStatus } from '../booking/index.js';
import { addDays } from '../booking/time.js';
import { formatLitres, formatRupees } from '../i18n/format.js';
import type { MessageKey } from '../i18n/index.js';
import { notifyBookingStatus } from '../notifications/booking.js';
import { allowed } from './permissions.js';
import {
  audit,
  button,
  copy,
  list,
  message,
  orderPermission,
  preview,
  prompt,
  type Admin,
  type Change,
  type Choice,
  type OrderAction,
  type Screen,
} from './types.js';

interface Order {
  id: string;
  user_id: string;
  code: string;
  date: string;
  time: string;
  status: BookingStatus;
  name: string | null;
  phone: string | null;
  qty_litres: number;
  area: string;
  address_text: string | null;
  price: number;
  is_test: boolean;
}

const projection =
  'SELECT b.id,b.user_id,b.code,b.status,b.qty_litres,b.address_text,b.price,b.is_test,u.name,u.phone,a.name AS area,' +
  " to_char(s.date,'YYYY-MM-DD') AS date, to_char(s.start_time,'HH24:MI') || '–' || to_char(s.end_time,'HH24:MI') AS time" +
  ' FROM bookings b JOIN users u ON u.id=b.user_id JOIN areas a ON a.id=b.area_id JOIN slots s ON s.id=b.slot_id';

const orderActions: Record<BookingStatus, readonly OrderAction[]> = {
  HELD: [],
  PENDING: ['accept', 'reject', 'cancel'],
  CONFIRMED: ['dispatch', 'deliver', 'fail', 'cancel'],
  DISPATCHED: ['deliver', 'fail', 'cancel'],
  DELIVERED: [],
  FAILED: [],
  CANCELLED: [],
  REJECTED: [],
  EXPIRED: [],
};

export const actionLabel: Record<OrderAction, MessageKey> = {
  accept: 'admin.accept',
  reject: 'admin.reject',
  dispatch: 'admin.dispatch',
  deliver: 'admin.deliver',
  fail: 'admin.fail',
  cancel: 'admin.cancel',
};

export function validReason(reason: string): boolean {
  return reason.trim().length > 0 && [...reason].length <= 240;
}

export function orderSearch(term: string): { code: string | null; phone: string | null } | null {
  if (/^[A-Z]{2,6}-\d{1,16}$/i.test(term)) return { code: term.toUpperCase(), phone: null };
  if (/^\+?[1-9]\d{7,14}$/.test(term))
    return { code: null, phone: term.startsWith('+') ? term : '+' + term };
  return null;
}

function identifier(ctx: Admin, order: Order): string {
  return order.code + (order.is_test ? ' [' + copy(ctx, 'admin.testTag') + ']' : '');
}

export async function orders(
  ctx: Admin,
  kind: string,
  term: string,
  page: number,
): Promise<Screen> {
  const target = kind === 'search' ? orderSearch(term) : null;
  if (kind === 'search' && !target) return message(ctx, 'admin.invalid');
  const from = kind === 'tomorrow' || kind === 'upcoming' ? addDays(ctx.today, 1) : ctx.today;
  const to = kind === 'upcoming' ? addDays(from, 6) : from;
  const parameters = [kind, from, to, target?.code ?? null, target?.phone ?? null];
  const { rows } = await ctx.db.query<Order>(
    projection +
      ' WHERE b.code IS NOT NULL AND (' +
      " ($1 IN ('today','tomorrow','upcoming') AND s.date BETWEEN $2 AND $3)" +
      " OR ($1='completed' AND b.status='DELIVERED')" +
      " OR ($1='pending' AND b.status='PENDING')" +
      " OR ($1='delivery' AND b.status IN ('CONFIRMED','DISPATCHED'))" +
      " OR ($1='search' AND (b.code=$4 OR u.phone=$5)))" +
      " ORDER BY CASE WHEN $1='completed' THEN b.delivered_at END DESC NULLS LAST,s.date,s.start_time,b.id" +
      " LIMIT CASE WHEN $1='completed' THEN 50 ELSE NULL END FOR KEY SHARE OF u",
    parameters,
  );
  if (!rows.length) return message(ctx, 'admin.orderMissing');
  const keys: Record<string, MessageKey> = {
    today: 'admin.today',
    tomorrow: 'admin.tomorrow',
    upcoming: 'admin.upcoming',
    completed: 'admin.completed',
    pending: 'admin.pending',
    delivery: 'admin.statusAction',
    search: 'admin.search',
  };
  const overview = copy(ctx, keys[kind] ?? 'admin.orders');
  const group = new Map<string, number>();
  for (const row of rows) {
    const key = kind === 'upcoming' ? row.date : row.time;
    group.set(key, (group.get(key) ?? 0) + 1);
  }
  const body = ['today', 'tomorrow', 'upcoming'].includes(kind)
    ? [overview, ...Array.from(group, ([key, count]) => key + ' · ' + count)].join('\n')
    : overview;
  const choices = rows.map((row): Choice => ({
    title: identifier(ctx, row),
    command: 'order ' + row.code,
    description: [
      row.date,
      row.time,
      row.name,
      formatLitres(row.qty_litres),
      row.area,
      copy(ctx, ('status.' + row.status) as MessageKey),
    ]
      .filter(Boolean)
      .join(' · '),
  }));
  return {
    ...list(ctx, body, choices, 'orders ' + kind + (term ? ' ' + term : ''), page),
    relatedCustomers: [...new Set(rows.map((row) => Number(row.user_id)))],
  };
}

async function byCode(ctx: Admin, code: string): Promise<Order | undefined> {
  const { rows } = await ctx.db.query<Order>(projection + ' WHERE b.code=$1 FOR KEY SHARE OF u', [
    code.toUpperCase(),
  ]);
  return rows[0];
}

export async function orderDetail(ctx: Admin, code: string): Promise<Screen> {
  const order = await byCode(ctx, code);
  if (!order) return message(ctx, 'admin.orderMissing');
  const choices = orderActions[order.status]
    .filter((action) => allowed(ctx.role, orderPermission(action)))
    .map((action) => button(ctx, actionLabel[action], action + ' ' + order.code));
  const text = copy(ctx, 'admin.orderDetail', {
    code: identifier(ctx, order),
    status: copy(ctx, ('status.' + order.status) as MessageKey),
    date: order.date,
    time: order.time,
    name: order.name ?? '—',
    phone: order.phone ?? '—',
    quantity: formatLitres(order.qty_litres),
    area: order.area,
    address: order.address_text ?? '—',
    price: formatRupees(order.price),
  });
  return {
    ...list(ctx, text, choices, 'order ' + order.code),
    relatedCustomers: [Number(order.user_id)],
  };
}

export async function proposeOrder(
  ctx: Admin,
  action: OrderAction,
  code: string,
  reason: string,
): Promise<Screen> {
  const order = await byCode(ctx, code);
  if (!order) return message(ctx, 'admin.orderMissing');
  if (!orderActions[order.status].includes(action)) {
    return message(ctx, 'admin.orderChanged', {
      status: copy(ctx, ('status.' + order.status) as MessageKey),
    });
  }
  const requiresReason = ['cancel', 'reject', 'fail'].includes(action);
  if (requiresReason && !reason)
    return {
      ...prompt(ctx, 'admin.orderReason', action + ' ' + order.code),
      relatedCustomers: [Number(order.user_id)],
    };
  if (requiresReason && !validReason(reason)) return message(ctx, 'admin.invalid');
  const screen = preview(
    ctx,
    copy(ctx, actionLabel[action]) + ' · ' + identifier(ctx, order) + (reason ? '\n' + reason : ''),
    {
      type: 'order',
      id: Number(order.id),
      status: order.status,
      action,
      reason: requiresReason ? reason : '',
    },
  );
  return { ...screen, relatedCustomers: [Number(order.user_id)] };
}

export async function recordOrderChange(
  ctx: Admin,
  action: OrderAction,
  before: Booking,
  after: Booking,
  reason: string,
): Promise<void> {
  await audit(
    ctx,
    action,
    'booking',
    after.id,
    { status: before.status },
    { status: after.status },
  );
  await notifyBookingStatus(ctx.db, ctx.config, after, reason);
}

export async function applyOrder(
  ctx: Admin,
  change: Extract<Change, { type: 'order' }>,
): Promise<Screen> {
  const before = await ctx.engine.getBooking(change.id);
  if (!before?.code) return message(ctx, 'admin.orderMissing');
  await ctx.db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [before.userId]);
  if (before.status !== change.status)
    return message(ctx, 'admin.orderChanged', {
      status: copy(ctx, ('status.' + before.status) as MessageKey),
    });
  const { id, action, reason } = change;
  const actor = { kind: 'admin' as const, userId: ctx.id };
  const result = await (action === 'accept'
    ? ctx.engine.accept(id, ctx.id)
    : action === 'reject'
      ? ctx.engine.reject(id, ctx.id, reason)
      : action === 'cancel'
        ? ctx.engine.cancel(id, actor, reason)
        : ctx.engine.updateStatus(
            id,
            action === 'dispatch' ? 'DISPATCHED' : action === 'deliver' ? 'DELIVERED' : 'FAILED',
            ctx.id,
            reason || undefined,
          ));
  if (!result.ok) {
    const current = await ctx.engine.getBooking(id);
    return current
      ? message(ctx, 'admin.orderChanged', {
          status: copy(ctx, ('status.' + current.status) as MessageKey),
        })
      : message(ctx, 'admin.orderMissing');
  }
  await recordOrderChange(ctx, action, before, result.booking, reason);
  const detail = await orderDetail(ctx, before.code);
  return {
    ...detail,
    text:
      copy(ctx, 'admin.orderUpdated', {
        code: before.code,
        status: copy(ctx, ('status.' + result.booking.status) as MessageKey),
      }) +
      '\n\n' +
      detail.text,
  };
}
