import { DAYS } from '../config/schema.js';
import type { MessageKey } from '../i18n/index.js';
import {
  applyCatalogue,
  catalogueMenu,
  copyField,
  normalizePhone,
  proposeArea,
  proposeAreaEdit,
  proposeCopy,
  proposeHours,
  proposePrice,
  proposeStaff,
  validName,
} from './catalogue.js';
import { applyOrder, orderDetail, orders, proposeOrder } from './orders.js';
import { allowed, type Permission } from './permissions.js';
import { report } from './reports.js';
import {
  applySlot,
  dateFrom,
  offerDayClose,
  proposeDay,
  proposeSlot,
  slotsMenu,
  validClock,
  viewSlot,
  viewSlots,
  whole,
} from './slots.js';
import {
  button,
  copy,
  list,
  message,
  orderPermission,
  permissionForChange,
  prompt,
  type Admin,
  type Change,
  type OrderAction,
  type Screen,
} from './types.js';

const formKeys: Record<string, MessageKey> = {
  search: 'admin.searchPrompt',
  slots: 'admin.slotDate',
  close: 'admin.slotDate',
  open: 'admin.slotDate',
  'slot-create': 'admin.slotCreatePrompt',
  'slot-capacity': 'admin.slotCapacityPrompt',
  generate: 'admin.slotGeneratePrompt',
  price: 'admin.pricePrompt',
  'area-add': 'admin.areaAddPrompt',
  'area-rename': 'admin.areaRenamePrompt',
  'area-surcharge': 'admin.areaSurchargePrompt',
  'hours-set': 'admin.hoursPrompt',
  'holiday-add': 'admin.holidayPrompt',
  'copy-set': 'admin.copyPrompt',
  'staff-set': 'admin.staffPrompt',
};

const rules: Partial<Record<string, Permission>> = {
  today: 'orders',
  tomorrow: 'orders',
  upcoming: 'orders',
  completed: 'orders',
  orders: 'orders',
  search: 'orders',
  order: 'orders',
  'orders-menu': 'orders',
  dispatch: 'delivery',
  deliver: 'delivery',
  fail: 'delivery',
  accept: 'approvals',
  reject: 'approvals',
  cancel: 'approvals',
  slots: 'slots',
  slot: 'slots',
  'slot-menu': 'slots',
  'slot-create': 'slots',
  'slot-capacity': 'slots',
  'slot-status': 'slots',
  generate: 'slots',
  close: 'slots',
  open: 'slots',
  'day-keep': 'slots',
  'day-cancel': 'slots',
  pricing: 'catalogue',
  price: 'catalogue',
  'areas-hours': 'catalogue',
  areas: 'catalogue',
  area: 'catalogue',
  'area-add': 'catalogue',
  'area-rename': 'catalogue',
  'area-surcharge': 'catalogue',
  'area-remove': 'catalogue',
  hours: 'catalogue',
  'hours-set': 'catalogue',
  holidays: 'catalogue',
  'holiday-add': 'catalogue',
  'holiday-remove': 'catalogue',
  copy: 'catalogue',
  'copy-set': 'catalogue',
  staff: 'staff',
  'staff-member': 'staff',
  'staff-set': 'staff',
  'staff-remove': 'staff',
  settings: 'staff',
  report: 'reports',
  reports: 'reports',
};

const orderKinds = new Set([
  'today',
  'tomorrow',
  'upcoming',
  'completed',
  'pending',
  'delivery',
  'search',
]);
const actions: readonly OrderAction[] = [
  'accept',
  'reject',
  'cancel',
  'dispatch',
  'deliver',
  'fail',
];

export function mainMenu(ctx: Admin): Screen {
  const choices = [button(ctx, 'admin.today', 'today')];
  if (allowed(ctx.role, 'slots')) choices.push(button(ctx, 'admin.slots', 'slot-menu'));
  choices.push(button(ctx, 'menu.more', 'more'));
  return { ...message(ctx, 'admin.title', { business: ctx.config.business.name }), choices };
}

function help(ctx: Admin): Screen {
  const sections: MessageKey[] = ['admin.helpText', 'admin.helpOrders'];
  if (allowed(ctx.role, 'approvals')) sections.push('admin.helpApprovals');
  if (allowed(ctx.role, 'slots')) sections.push('admin.helpSlots');
  if (allowed(ctx.role, 'reports')) sections.push('admin.helpReports');
  if (allowed(ctx.role, 'relay')) sections.push('admin.helpRelay');
  return {
    text: sections.map((key) => copy(ctx, key)).join('\n\n'),
    choices: [button(ctx, 'admin.back', 'menu')],
  };
}

function parse(text: string): { key: string; rest: string } {
  const split = text.search(/\s/u);
  return split < 0
    ? { key: text.toLowerCase(), rest: '' }
    : { key: text.slice(0, split).toLowerCase(), rest: text.slice(split).trim() };
}

export async function commit(ctx: Admin, change: Change): Promise<Screen> {
  const permission =
    change.type === 'order' ? orderPermission(change.action) : permissionForChange[change.type];
  if (!allowed(ctx.role, permission)) return message(ctx, 'admin.denied');
  switch (change.type) {
    case 'order':
      return applyOrder(ctx, change);
    case 'slotCreate':
    case 'slotCapacity':
    case 'slotStatus':
    case 'generate':
    case 'dayClose':
    case 'dayOpen':
      return applySlot(ctx, change);
    default:
      return applyCatalogue(ctx, change);
  }
}

export async function command(ctx: Admin, text: string, page = 0): Promise<Screen> {
  const { key, rest } = parse(text);
  const permission = Object.hasOwn(rules, key) ? rules[key] : undefined;
  const invalid = () => message(ctx, 'admin.invalid');
  if (permission && !allowed(ctx.role, permission)) return message(ctx, 'admin.denied');
  const [first = '', second = '', third = '', fourth = '', fifth] = rest.split(/\s+/u);
  const number = whole(first, 1);

  if (actions.some((action) => action === key)) {
    if (!first) return invalid();
    const proposal = await proposeOrder(
      ctx,
      key as OrderAction,
      first,
      rest.slice(first.length).trim(),
    );
    if (key === 'deliver' && proposal.change?.type === 'order')
      return applyOrder(ctx, proposal.change);
    return proposal;
  }
  switch (key) {
    case 'hi':
    case 'hello':
    case 'menu':
    case 'admin':
    case 'नमस्ते':
    case 'मेनू':
      return mainMenu(ctx);
    case 'help':
    case 'मदद':
      return help(ctx);
    case 'page': {
      const target = rest.slice(first.length).trim();
      const offset = whole(first, 0, 10000);
      if (offset === null || /^page(?:\s|$)/i.test(target)) return invalid();
      return command(ctx, target, offset);
    }
    case 'more':
      return morePage(ctx, copy(ctx, 'menu.more'), page);
    case 'orders-menu':
      return list(
        ctx,
        copy(ctx, 'admin.orders'),
        [
          button(ctx, 'admin.today', 'today'),
          button(ctx, 'admin.tomorrow', 'tomorrow'),
          button(ctx, 'admin.upcoming', 'upcoming'),
          button(ctx, 'admin.completed', 'completed'),
          button(ctx, 'admin.search', 'form search'),
        ],
        key,
      );
    case 'today':
    case 'tomorrow':
    case 'upcoming':
    case 'completed':
      return orders(ctx, key, '', page);
    case 'orders':
      return orderKinds.has(first)
        ? orders(ctx, first, rest.slice(first.length).trim(), page)
        : invalid();
    case 'search':
      return rest ? orders(ctx, 'search', rest, page) : prompt(ctx, 'admin.searchPrompt', 'search');
    case 'order':
      return first ? orderDetail(ctx, first) : invalid();
    case 'slot-menu':
      return slotsMenu(ctx);
    case 'slots': {
      const date = dateFrom(ctx, first || 'today');
      return date ? viewSlots(ctx, date, page) : invalid();
    }
    case 'slot':
      return number !== null ? viewSlot(ctx, number) : invalid();
    case 'slot-create': {
      const date = dateFrom(ctx, first);
      const capacity = whole(fourth, 1);
      return date &&
        validClock.test(second) &&
        validClock.test(third) &&
        second < third &&
        capacity !== null &&
        fifth === undefined
        ? proposeSlot(ctx, { type: 'slotCreate', date, start: second, end: third, capacity })
        : invalid();
    }
    case 'slot-capacity': {
      const capacity = whole(second);
      return number !== null && capacity !== null && !third
        ? proposeSlot(ctx, { type: 'slotCapacity', id: number, capacity })
        : invalid();
    }
    case 'slot-status':
      return number !== null && (second === 'enable' || second === 'disable')
        ? proposeSlot(ctx, { type: 'slotStatus', id: number, enable: second === 'enable' })
        : invalid();
    case 'generate': {
      const days = whole(first, 1, 60);
      return days !== null && !second ? proposeSlot(ctx, { type: 'generate', days }) : invalid();
    }
    case 'close':
    case 'open':
    case 'holiday-remove': {
      const date = dateFrom(ctx, first);
      if (!date || date < ctx.today) return invalid();
      return key === 'close'
        ? offerDayClose(ctx, date)
        : proposeSlot(ctx, { type: 'dayOpen', date, holiday: key === 'holiday-remove' });
    }
    case 'holiday-add': {
      const [rawDate = '', rawNote = '', extra] = rest.split('|');
      const date = dateFrom(ctx, rawDate.trim());
      const note = rawNote.trim();
      return date && date >= ctx.today && [...note].length <= 240 && extra === undefined
        ? offerDayClose(ctx, date, note)
        : invalid();
    }
    case 'day-keep':
    case 'day-cancel': {
      const date = dateFrom(ctx, first);
      if (!date || date < ctx.today || !(second === 'day' || second.startsWith('holiday:')))
        return invalid();
      let holiday: string | undefined;
      if (second.startsWith('holiday:')) {
        if (!allowed(ctx.role, 'catalogue')) return message(ctx, 'admin.denied');
        try {
          holiday = decodeURIComponent(second.slice('holiday:'.length));
        } catch {
          return invalid();
        }
        if ([...holiday].length > 240) return invalid();
      }
      return proposeDay(
        ctx,
        date,
        key === 'day-cancel',
        holiday,
        rest.slice(rest.indexOf(second, first.length) + second.length).trim(),
      );
    }
    case 'pricing':
    case 'areas-hours':
    case 'areas':
    case 'area':
    case 'hours':
    case 'holidays':
    case 'copy':
    case 'staff':
    case 'staff-member':
      return catalogueMenu(ctx, key, page, first);
    case 'price': {
      const value = whole(second, 1);
      return first && value !== null && !third ? proposePrice(ctx, first, value) : invalid();
    }
    case 'area-add': {
      const [rawName = '', rawFee = '', rawCodes = '', extra] = rest.split('|');
      const name = rawName.trim();
      const surcharge = rawFee.trim() ? whole(rawFee.trim()) : 0;
      const pincodes = rawCodes.trim() ? rawCodes.split(',').map((code) => code.trim()) : [];
      return extra === undefined &&
        validName(name) &&
        surcharge !== null &&
        pincodes.length <= 30 &&
        pincodes.every((code) => /^[1-9]\d{5}$/.test(code))
        ? proposeArea(ctx, name, surcharge, [...new Set(pincodes)])
        : invalid();
    }
    case 'area-rename': {
      const name = rest.slice(first.length).trim();
      return number !== null && validName(name)
        ? proposeAreaEdit(ctx, number, 'name', name)
        : invalid();
    }
    case 'area-surcharge': {
      const value = whole(second);
      return number !== null && value !== null && !third
        ? proposeAreaEdit(ctx, number, 'surcharge', value)
        : invalid();
    }
    case 'area-remove':
      return number !== null && !second ? proposeAreaEdit(ctx, number, 'active', false) : invalid();
    case 'hours-set': {
      const day = DAYS.find((value) => value === first.toLowerCase());
      const [open, close, extra] = second.split('-');
      const valid =
        second.toLowerCase() === 'closed' ||
        (open &&
          close &&
          !extra &&
          validClock.test(open) &&
          validClock.test(close) &&
          open < close);
      return day && valid && !third ? proposeHours(ctx, day, second.toLowerCase()) : invalid();
    }
    case 'copy-set': {
      const language = ctx.config.languages.enabled.find((value) => value === first);
      const value = rest.slice(rest.indexOf(second, first.length) + second.length).trim();
      return language && copyField(second) && value && [...value].length <= 900
        ? proposeCopy(ctx, language, second, value.toLowerCase() === 'reset' ? null : value)
        : invalid();
    }
    case 'staff-set':
    case 'staff-remove': {
      const phone = normalizePhone(first);
      const role = second.toLowerCase();
      if (!phone || third) return invalid();
      if (key === 'staff-remove') return !second ? proposeStaff(ctx, phone, 'customer') : invalid();
      return role === 'manager' || role === 'staff' ? proposeStaff(ctx, phone, role) : invalid();
    }
    case 'settings':
      return message(ctx, 'admin.settingsText', {
        phone: ctx.config.business.contact_phone,
        mode: copy(
          ctx,
          ctx.config.booking.confirmation_mode === 'auto' ? 'admin.auto' : 'admin.manual',
        ),
        languages: ctx.config.languages.enabled.join(', '),
        days: ctx.config.slots.booking_window_days,
      });
    case 'reports':
      return list(
        ctx,
        copy(ctx, 'admin.reports'),
        [
          button(ctx, 'admin.reportToday', 'report today'),
          button(ctx, 'admin.reportMonth', 'report month'),
        ],
        key,
      );
    case 'report':
      return first === 'today' || first === 'month' ? report(ctx, first) : invalid();
    case 'form': {
      const action = Object.hasOwn(formKeys, first) ? formKeys[first] : undefined;
      const grant = Object.hasOwn(rules, first) ? rules[first] : undefined;
      if (!action || !grant) return invalid();
      if (!allowed(ctx.role, grant)) return message(ctx, 'admin.denied');
      return prompt(ctx, first === 'slot-create' && second ? 'admin.slotTimePrompt' : action, rest);
    }
    default:
      return {
        ...mainMenu(ctx),
        text: copy(ctx, 'common.notUnderstood') + '\n\n' + mainMenu(ctx).text,
      };
  }
}

function morePage(ctx: Admin, text: string, page: number): Screen {
  const rows = [button(ctx, 'admin.orders', 'orders-menu')];
  if (allowed(ctx.role, 'approvals')) rows.push(button(ctx, 'admin.pending', 'orders pending'));
  if (allowed(ctx.role, 'delivery'))
    rows.push(button(ctx, 'admin.statusAction', 'orders delivery'));
  if (allowed(ctx.role, 'catalogue'))
    rows.push(
      button(ctx, 'admin.pricing', 'pricing'),
      button(ctx, 'admin.areasHours', 'areas-hours'),
      button(ctx, 'admin.copy', 'copy'),
    );
  if (allowed(ctx.role, 'reports')) rows.push(button(ctx, 'admin.reports', 'reports'));
  if (allowed(ctx.role, 'staff'))
    rows.push(button(ctx, 'admin.staff', 'staff'), button(ctx, 'admin.settings', 'settings'));
  rows.push(button(ctx, 'admin.help', 'help'));
  return list(ctx, text, rows, 'more', page);
}
