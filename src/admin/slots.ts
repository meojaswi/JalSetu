import { z } from 'zod';
import { deliveryDayClosed, generateSlots, getSlot } from '../booking/index.js';
import { lockSlotStructure } from '../booking/slots.js';
import { addDays, localDate, localTime, zonedToUtc } from '../booking/time.js';
import type { MessageKey } from '../i18n/index.js';
import { recordOrderChange, validReason } from './orders.js';
import {
  audit,
  button,
  copy,
  list,
  message,
  preview,
  prompt,
  type Admin,
  type Change,
  type Screen,
} from './types.js';

export function dateFrom(ctx: Admin, value: string): string | null {
  const valueLower = value.toLowerCase();
  if (valueLower === 'today') return ctx.today;
  if (valueLower === 'tomorrow') return addDays(ctx.today, 1);
  if (z.iso.date().safeParse(value).success) return value;
  const parts = /^(\d{2})-(\d{2})$/.exec(value);
  if (!parts) return null;
  const suffix = '-' + parts[2] + '-' + parts[1];
  const year = Number(ctx.today.slice(0, 4));
  const usual = year + suffix;
  const next = usual < ctx.today ? year + 1 + suffix : usual;
  return z.iso.date().safeParse(next).success ? next : null;
}

export function whole(value: string, min = 0, max = 2_147_483_647): number | null {
  if (!/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : null;
}

export const validClock = /^([01]\d|2[0-3]):[0-5]\d$/;
const displayStatus: Record<string, MessageKey> = {
  OPEN: 'admin.stateOpen',
  FULL: 'admin.stateFull',
  DISABLED: 'admin.stateDisabled',
  CLOSED: 'admin.stateClosed',
};

export function slotsMenu(ctx: Admin): Screen {
  return list(
    ctx,
    copy(ctx, 'admin.slots'),
    [
      button(ctx, 'admin.viewSlots', 'form slots'),
      button(ctx, 'admin.slotCreate', 'form slot-create'),
      button(ctx, 'admin.slotGenerate', 'form generate'),
      button(ctx, 'admin.dayClose', 'form close'),
      button(ctx, 'admin.dayOpen', 'form open'),
    ],
    'slot-menu',
  );
}

export async function viewSlots(ctx: Admin, date: string, page: number): Promise<Screen> {
  const { rows } = await ctx.db.query<{
    id: string;
    time: string;
    booked_count: number;
    capacity: number;
    status: string;
  }>(
    "SELECT id, to_char(start_time,'HH24:MI') || '–' || to_char(end_time,'HH24:MI') AS time," +
      ' booked_count,capacity,status FROM slots WHERE date=$1 ORDER BY start_time,id',
    [date],
  );
  const closed = await deliveryDayClosed(ctx.db, date);
  const title = date + (closed ? ' · ' + copy(ctx, 'admin.stateDisabled') : '');
  const choices = rows.map((row) => ({
    title: row.time,
    command: 'slot ' + row.id,
    description:
      row.booked_count +
      '/' +
      row.capacity +
      ' · ' +
      copy(
        ctx,
        displayStatus[closed && row.status !== 'CLOSED' ? 'DISABLED' : row.status] ??
          'admin.stateClosed',
      ),
  }));
  return list(
    ctx,
    title + (choices.length ? '' : '\n' + copy(ctx, 'admin.slotMissing')),
    [
      ...choices,
      button(ctx, 'admin.slotCreate', 'form slot-create ' + date),
      button(ctx, 'admin.dayClose', 'close ' + date),
      button(ctx, 'admin.dayOpen', 'open ' + date),
    ],
    'slots ' + date,
    page,
  );
}

export async function viewSlot(ctx: Admin, id: number): Promise<Screen> {
  const slot = await getSlot(ctx.db, id);
  if (!slot) return message(ctx, 'admin.slotMissing');
  const actions = [];
  if (slot.status !== 'CLOSED' && slot.endsAt > ctx.now) {
    actions.push(button(ctx, 'admin.slotCapacity', 'form slot-capacity ' + id));
    actions.push(
      button(
        ctx,
        slot.status === 'DISABLED' ? 'admin.slotEnable' : 'admin.slotDisable',
        'slot-status ' + id + (slot.status === 'DISABLED' ? ' enable' : ' disable'),
      ),
    );
  }
  const closed = await deliveryDayClosed(ctx.db, slot.date);
  return list(
    ctx,
    slot.date +
      '\n' +
      copy(ctx, 'admin.slotLine', {
        time: slot.startTime + '–' + slot.endTime,
        booked: slot.bookedCount,
        capacity: slot.capacity,
        status: copy(
          ctx,
          displayStatus[closed && slot.status !== 'CLOSED' ? 'DISABLED' : slot.status] ??
            'admin.stateClosed',
        ),
      }),
    actions,
    'slot ' + id,
  );
}

async function dayOrders(ctx: Admin, date: string): Promise<number[]> {
  const { rows } = await ctx.db.query<{ id: string }>(
    'SELECT b.id FROM bookings b JOIN slots s ON s.id=b.slot_id WHERE s.date=$1' +
      " AND b.status IN ('PENDING','CONFIRMED','DISPATCHED') ORDER BY b.id",
    [date],
  );
  return rows.map((row) => Number(row.id));
}

function dayChoices(ctx: Admin, date: string, orders: number[], holiday?: string): Screen {
  const suffix =
    date + (holiday === undefined ? ' day' : ' holiday:' + encodeURIComponent(holiday));
  return {
    ...message(ctx, 'admin.dayQuestion', { date, count: orders.length }),
    choices: [
      button(ctx, 'admin.dayKeep', 'day-keep ' + suffix),
      ...(orders.length ? [button(ctx, 'admin.dayCancel', 'day-cancel ' + suffix)] : []),
      button(ctx, 'common.cancel', 'menu'),
    ],
  };
}

export async function offerDayClose(ctx: Admin, date: string, holiday?: string): Promise<Screen> {
  return dayChoices(ctx, date, await dayOrders(ctx, date), holiday);
}

export async function proposeDay(
  ctx: Admin,
  date: string,
  cancel: boolean,
  holiday?: string,
  reason = '',
): Promise<Screen> {
  const ids = await dayOrders(ctx, date);
  const suffix =
    date + (holiday === undefined ? ' day' : ' holiday:' + encodeURIComponent(holiday));
  if (cancel && !reason) return prompt(ctx, 'admin.dayReason', 'day-cancel ' + suffix);
  if (cancel && !validReason(reason)) return message(ctx, 'admin.invalid');
  return preview(
    ctx,
    copy(ctx, 'admin.dayQuestion', { date, count: ids.length }) +
      '\n' +
      copy(ctx, cancel ? 'admin.dayCancel' : 'admin.dayKeep') +
      (reason ? '\n' + reason : ''),
    {
      type: 'dayClose',
      date,
      cancel,
      reason,
      orderIds: ids,
      ...(holiday === undefined ? {} : { holiday }),
    },
  );
}

export async function proposeSlot(
  ctx: Admin,
  change: Extract<
    Change,
    { type: 'slotCreate' | 'slotCapacity' | 'slotStatus' | 'generate' | 'dayOpen' }
  >,
): Promise<Screen> {
  switch (change.type) {
    case 'slotCreate':
      return preview(
        ctx,
        change.date + ' · ' + change.start + '–' + change.end + ' · ' + change.capacity,
        change,
      );
    case 'generate':
      return preview(ctx, copy(ctx, 'admin.slotGenerate') + ' · ' + change.days, change);
    case 'dayOpen':
      return preview(
        ctx,
        copy(ctx, change.holiday ? 'admin.holidayRemove' : 'admin.dayOpen') + ' · ' + change.date,
        change,
      );
    case 'slotStatus':
    case 'slotCapacity': {
      const slot = await getSlot(ctx.db, change.id);
      if (!slot || slot.status === 'CLOSED' || slot.endsAt <= ctx.now)
        return message(ctx, 'admin.slotMissing');
      if (change.type === 'slotCapacity') {
        if (change.capacity < slot.bookedCount)
          return message(ctx, 'admin.slotTooSmall', { booked: slot.bookedCount });
        return preview(
          ctx,
          slot.date +
            ' · ' +
            slot.startTime +
            '–' +
            slot.endTime +
            '\n' +
            slot.capacity +
            ' → ' +
            change.capacity,
          change,
        );
      }
      return preview(
        ctx,
        copy(ctx, change.enable ? 'admin.slotEnable' : 'admin.slotDisable') +
          ' · ' +
          slot.date +
          ' · ' +
          slot.startTime +
          '–' +
          slot.endTime,
        change,
      );
    }
  }
}

const blockDay = 'SELECT id FROM slots WHERE date=$1 ORDER BY id FOR UPDATE';

async function applyDayClose(
  ctx: Admin,
  change: Extract<Change, { type: 'dayClose' }>,
): Promise<Screen> {
  await lockSlotStructure(ctx.db);
  if (change.cancel && change.orderIds.length) {
    await ctx.db.query(
      'SELECT id FROM users WHERE id IN (SELECT user_id FROM bookings WHERE id=ANY($1::bigint[])) ORDER BY id FOR NO KEY UPDATE',
      [change.orderIds],
    );
    await ctx.db.query(
      'SELECT id FROM bookings WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE',
      [change.orderIds],
    );
  }
  await ctx.db.query(blockDay, [change.date]);
  const ids = await dayOrders(ctx, change.date);
  if (change.cancel && ids.join(',') !== change.orderIds.join(',')) {
    const screen = dayChoices(ctx, change.date, ids, change.holiday);
    return { ...screen, text: copy(ctx, 'admin.dayChanged') + '\n\n' + screen.text };
  }
  const wasClosed = await deliveryDayClosed(ctx.db, change.date);
  if (change.holiday !== undefined) {
    await ctx.db.query(
      'INSERT INTO holidays (date,note) VALUES ($1,$2) ON CONFLICT(date) DO UPDATE SET note=excluded.note',
      [change.date, change.holiday || null],
    );
  } else {
    await ctx.db.query(
      'INSERT INTO closed_delivery_days (date) VALUES ($1) ON CONFLICT DO NOTHING',
      [change.date],
    );
  }
  let cancelled = 0;
  if (change.cancel) {
    for (const id of ids) {
      const before = await ctx.engine.getBooking(id);
      if (!before?.code) continue;
      const result = await ctx.engine.cancel(id, { kind: 'admin', userId: ctx.id }, change.reason);
      if (!result.ok) continue;
      await recordOrderChange(ctx, 'cancel', before, result.booking, change.reason);
      cancelled++;
    }
  }
  await audit(
    ctx,
    change.holiday === undefined ? 'close' : 'holiday_add',
    'delivery_day',
    change.date,
    { closed: wasClosed },
    { closed: true, cancelled },
  );
  return message(ctx, 'admin.dayResult', { date: change.date, count: cancelled });
}

export async function applySlot(
  ctx: Admin,
  change: Extract<
    Change,
    { type: 'slotCreate' | 'slotCapacity' | 'slotStatus' | 'generate' | 'dayClose' | 'dayOpen' }
  >,
): Promise<Screen> {
  switch (change.type) {
    case 'dayClose':
      return applyDayClose(ctx, change);
    case 'dayOpen': {
      await lockSlotStructure(ctx.db);
      await ctx.db.query(blockDay, [change.date]);
      const deleted = change.holiday
        ? await ctx.db.query('DELETE FROM holidays WHERE date=$1', [change.date])
        : await ctx.db.query('DELETE FROM closed_delivery_days WHERE date=$1', [change.date]);
      if (deleted.rowCount) {
        await audit(
          ctx,
          change.holiday ? 'holiday_remove' : 'open',
          'delivery_day',
          change.date,
          { closed: true },
          { closed: await deliveryDayClosed(ctx.db, change.date) },
        );
      }
      return viewSlots(ctx, change.date, 0);
    }
    case 'generate': {
      const count = await generateSlots(ctx.db, ctx.engine.policy, ctx.now, change.days);
      await audit(ctx, 'generate', 'slot_template', ctx.today, null, { days: change.days, count });
      return message(ctx, 'admin.slotGenerated', { count });
    }
    case 'slotCreate': {
      const { date, start, end, capacity } = change;
      const zone = ctx.config.business.timezone;
      await lockSlotStructure(ctx.db);
      const startAt = zonedToUtc(date, start, zone);
      const endAt = zonedToUtc(date, end, zone);
      if (
        startAt <= ctx.now ||
        endAt <= startAt ||
        localDate(startAt, zone) !== date ||
        localTime(startAt, zone) !== start ||
        localTime(endAt, zone) !== end ||
        (await deliveryDayClosed(ctx.db, date))
      ) {
        return message(ctx, 'admin.invalid');
      }
      await ctx.db.query(blockDay, [date]);
      const {
        rows: [row],
      } = await ctx.db.query<{ id: string }>(
        "INSERT INTO slots (date,start_time,end_time,starts_at,ends_at,capacity,source) SELECT $1,$2,$3,$4,$5,$6,'manual'" +
          ' WHERE NOT EXISTS (SELECT 1 FROM slots WHERE date=$1 AND start_time<$3 AND end_time>$2)' +
          ' ON CONFLICT (date,start_time,end_time) DO NOTHING RETURNING id',
        [date, start, end, startAt, endAt, capacity],
      );
      if (!row) return message(ctx, 'admin.slotOverlap');
      await audit(ctx, 'create', 'slot', row.id, null, { date, start, end, capacity });
      return viewSlot(ctx, Number(row.id));
    }
    case 'slotCapacity':
    case 'slotStatus': {
      const slot = await getSlot(ctx.db, change.id, true);
      if (!slot || slot.status === 'CLOSED' || slot.endsAt <= ctx.now)
        return message(ctx, 'admin.slotMissing');
      const capacity = change.type === 'slotCapacity' ? change.capacity : slot.capacity;
      if (capacity < slot.bookedCount)
        return message(ctx, 'admin.slotTooSmall', { booked: slot.bookedCount });
      const disabled = change.type === 'slotStatus' ? !change.enable : slot.status === 'DISABLED';
      const status = disabled ? 'DISABLED' : capacity === slot.bookedCount ? 'FULL' : 'OPEN';
      await ctx.db.query('UPDATE slots SET capacity=$2, status=$3, version=version+1 WHERE id=$1', [
        slot.id,
        capacity,
        status,
      ]);
      await audit(
        ctx,
        change.type === 'slotStatus' ? 'set_status' : 'set_capacity',
        'slot',
        slot.id,
        { capacity: slot.capacity, status: slot.status },
        { capacity, status },
      );
      return viewSlot(ctx, slot.id);
    }
  }
}
