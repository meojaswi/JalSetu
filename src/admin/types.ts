import type pg from 'pg';
import type { BookingEngine } from '../booking/index.js';
import type { ClientConfig, Day, Language } from '../config/schema.js';
import { t, type MessageKey } from '../i18n/index.js';
import type { Role, Permission } from './permissions.js';

export interface Admin {
  db: pg.PoolClient;
  id: number;
  role: Role;
  language: Language;
  now: Date;
  today: string;
  config: ClientConfig;
  engine: BookingEngine;
  messageId: string;
}

export interface Choice {
  title: string;
  command: string;
  description?: string;
}

export type OrderAction = 'accept' | 'reject' | 'cancel' | 'dispatch' | 'deliver' | 'fail';
export type CopyField = keyof NonNullable<ClientConfig['bot_copy'][Language]>;

export type Change =
  | { type: 'order'; id: number; action: OrderAction; reason: string; status: string }
  | { type: 'slotCreate'; date: string; start: string; end: string; capacity: number }
  | { type: 'slotCapacity'; id: number; capacity: number }
  | { type: 'slotStatus'; id: number; enable: boolean }
  | { type: 'generate'; days: number }
  | {
      type: 'dayClose';
      date: string;
      cancel: boolean;
      reason: string;
      orderIds: number[];
      holiday?: string;
    }
  | { type: 'dayOpen'; date: string; holiday: boolean }
  | { type: 'price'; id: number; value: number; previous: number }
  | { type: 'areaAdd'; name: string; surcharge: number; pincodes: string[] }
  | {
      type: 'areaEdit';
      id: number;
      field: 'name' | 'active' | 'surcharge';
      value: string | boolean | number;
      previous: string | boolean | number;
    }
  | { type: 'hours'; day: Day; value: string; previous: string }
  | {
      type: 'copy';
      language: Language;
      field: CopyField;
      value: string | null;
      previous: string | null;
    }
  | {
      type: 'staff';
      phone: string;
      value: 'customer' | 'manager' | 'staff';
      previous: Role | null;
    };

export interface Screen {
  text: string;
  choices?: Choice[];
  input?: string;
  change?: Change;
  relatedCustomers?: number[];
}

export function copy(
  ctx: Admin,
  key: MessageKey,
  params: Record<string, string | number> = {},
): string {
  return t(ctx.language, key, params);
}

export function button(ctx: Admin, key: MessageKey, command: string): Choice {
  return { title: copy(ctx, key), command };
}

export function message(
  ctx: Admin,
  key: MessageKey,
  params: Record<string, string | number> = {},
): Screen {
  return { text: copy(ctx, key, params) };
}

export function prompt(ctx: Admin, key: MessageKey, input: string): Screen {
  return { ...message(ctx, key), input, choices: [button(ctx, 'admin.back', 'menu')] };
}

export function preview(ctx: Admin, text: string, change: Change): Screen {
  return {
    text: copy(ctx, 'admin.preview') + '\n\n' + text,
    change,
    choices: [button(ctx, 'common.confirm', 'confirm'), button(ctx, 'common.cancel', 'menu')],
  };
}

export function list(
  ctx: Admin,
  text: string,
  choices: Choice[],
  command: string,
  page = 0,
): Screen {
  // Reserve three of WhatsApp's ten rows for Next, Previous, and the supplier menu.
  const pageSize = 7;
  const offset = page * pageSize;
  const options = choices.slice(offset, offset + pageSize);
  if (offset + pageSize < choices.length)
    options.push(button(ctx, 'flow.nextPage', 'page ' + (page + 1) + ' ' + command));
  if (page > 0) options.push(button(ctx, 'admin.previous', 'page ' + (page - 1) + ' ' + command));
  options.push(button(ctx, 'admin.back', 'menu'));
  return { text, choices: options };
}

export const permissionForChange: Record<Change['type'], Permission> = {
  order: 'approvals',
  slotCreate: 'slots',
  slotCapacity: 'slots',
  slotStatus: 'slots',
  generate: 'slots',
  dayClose: 'slots',
  dayOpen: 'slots',
  price: 'catalogue',
  areaAdd: 'catalogue',
  areaEdit: 'catalogue',
  hours: 'catalogue',
  copy: 'catalogue',
  staff: 'staff',
};

export function orderPermission(action: OrderAction): Permission {
  return action === 'dispatch' || action === 'deliver' || action === 'fail'
    ? 'delivery'
    : 'approvals';
}

/** Audit operational changes using IDs and structured values. Chat text and contact details stay out of the audit log. */
export async function audit(
  ctx: Admin,
  action: string,
  entity: string,
  id: string | number,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): Promise<void> {
  await ctx.db.query(
    'INSERT INTO audit_log (actor_user_id, action, entity, entity_id, before, after) VALUES ($1,$2,$3,$4,$5,$6)',
    [
      ctx.id,
      action,
      entity,
      String(id),
      before === null ? null : JSON.stringify(before),
      after === null ? null : JSON.stringify(after),
    ],
  );
}
