import { DAYS, type Day, type Language } from '../config/schema.js';
import { formatLitres, formatRupees } from '../i18n/format.js';
import type { MessageKey } from '../i18n/index.js';
import {
  audit,
  button,
  copy,
  list,
  message,
  preview,
  type Admin,
  type Change,
  type CopyField,
  type Screen,
} from './types.js';
import type { Role } from './permissions.js';

const fields: Record<CopyField, MessageKey> = {
  greeting: 'admin.copyGreeting',
  closed_message: 'admin.copyClosed',
  cancellation_policy: 'admin.copyCancel',
  confirmation_note: 'admin.copyConfirm',
  holiday_message: 'admin.copyHoliday',
};
const weekdays: Record<Day, MessageKey> = {
  mon: 'admin.mon',
  tue: 'admin.tue',
  wed: 'admin.wed',
  thu: 'admin.thu',
  fri: 'admin.fri',
  sat: 'admin.sat',
  sun: 'admin.sun',
};
type CatalogueChange = Extract<
  Change,
  { type: 'price' | 'areaAdd' | 'areaEdit' | 'hours' | 'copy' | 'staff' }
>;
interface Area {
  id: string;
  name: string;
  surcharge: number;
  pincodes: string[];
  active: boolean;
}
interface Staff {
  id: string;
  phone: string;
  role: Role;
}
interface Price {
  id: string;
  litres: number;
  price: number;
}

export function copyField(value: string): value is CopyField {
  return Object.hasOwn(fields, value);
}

export function validName(value: string): boolean {
  return [...value].length > 0 && [...value].length <= 80 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

export function normalizePhone(text: string): string | null {
  if (!/^\+?[1-9]\d{7,14}$/.test(text)) return null;
  return text.startsWith('+') ? text : '+' + text;
}

async function data(ctx: Admin, key: 'hours' | 'bot_copy') {
  const { rows } = await ctx.db.query<{ value: unknown }>(
    'SELECT value FROM settings WHERE key=$1',
    [key],
  );
  return rows[0]?.value;
}

async function getHours(ctx: Admin) {
  return ((await data(ctx, 'hours')) as typeof ctx.config.hours | undefined) ?? ctx.config.hours;
}

async function getCopy(ctx: Admin) {
  return (
    ((await data(ctx, 'bot_copy')) as typeof ctx.config.bot_copy | undefined) ?? ctx.config.bot_copy
  );
}

async function put(ctx: Admin, key: 'hours' | 'bot_copy', value: unknown): Promise<void> {
  await ctx.db.query(
    'INSERT INTO settings(key,value,updated_by) VALUES($1,$2,$3) ON CONFLICT(key) DO UPDATE' +
      ' SET value=excluded.value,updated_by=excluded.updated_by,updated_at=now()',
    [key, JSON.stringify(value), ctx.id],
  );
}

async function price(ctx: Admin, key: string): Promise<Price | undefined> {
  const { rows } = await ctx.db.query<Price>(
    'SELECT id,litres,price FROM products WHERE active AND (id::text=$1 OR config_key=$1) ORDER BY (id::text=$1) DESC LIMIT 1',
    [key],
  );
  return rows[0];
}

async function getArea(ctx: Admin, id: number): Promise<Area | undefined> {
  const { rows } = await ctx.db.query<Area>(
    'SELECT id,name,surcharge,pincodes,active FROM areas WHERE id=$1',
    [id],
  );
  return rows[0];
}

async function getStaff(ctx: Admin, phone: string): Promise<Staff | undefined> {
  const { rows } = await ctx.db.query<Staff>('SELECT id,phone,role FROM users WHERE phone=$1', [
    phone,
  ]);
  return rows[0];
}

function hoursValue(row: { open: string; close: string } | undefined): string {
  return row ? row.open + '-' + row.close : 'closed';
}

function compare(
  ctx: Admin,
  subject: string,
  before: string | number,
  after: string | number,
): string {
  return copy(ctx, 'admin.previewValue', { subject, before, after });
}

export async function catalogueMenu(
  ctx: Admin,
  kind: string,
  page: number,
  subject = '',
): Promise<Screen> {
  switch (kind) {
    case 'pricing': {
      const { rows } = await ctx.db.query<Price>(
        'SELECT id,litres,price FROM products WHERE active ORDER BY litres,id',
      );
      return list(
        ctx,
        copy(ctx, 'admin.pricing'),
        rows.map((row) => ({
          title: formatLitres(row.litres),
          description: formatRupees(row.price),
          command: 'form price ' + row.id,
        })),
        kind,
        page,
      );
    }
    case 'areas-hours':
      return list(
        ctx,
        copy(ctx, 'admin.areasHours'),
        [
          button(ctx, 'admin.areas', 'areas'),
          button(ctx, 'admin.hours', 'hours'),
          button(ctx, 'admin.holidays', 'holidays'),
        ],
        kind,
      );
    case 'areas': {
      const { rows } = await ctx.db.query<Area>(
        'SELECT id,name,surcharge,pincodes,active FROM areas WHERE active ORDER BY name,id',
      );
      return list(
        ctx,
        copy(ctx, 'admin.areas'),
        [
          button(ctx, 'admin.areaAdd', 'form area-add'),
          ...rows.map((row) => ({
            title: row.name,
            description: formatRupees(row.surcharge),
            command: 'area ' + row.id,
          })),
        ],
        kind,
        page,
      );
    }
    case 'area': {
      const area = await getArea(ctx, Number(subject));
      if (!area?.active) return message(ctx, 'admin.empty');
      return list(
        ctx,
        area.name + ' · ' + formatRupees(area.surcharge) + '\n' + area.pincodes.join(', '),
        [
          button(ctx, 'admin.areaRename', 'form area-rename ' + area.id),
          button(ctx, 'admin.areaSurcharge', 'form area-surcharge ' + area.id),
          button(ctx, 'admin.areaRemove', 'area-remove ' + area.id),
        ],
        kind,
      );
    }
    case 'hours': {
      const hours = await getHours(ctx);
      return list(
        ctx,
        copy(ctx, 'admin.hours'),
        DAYS.map((day) => ({
          title: copy(ctx, weekdays[day]),
          description: hours[day] ? hoursValue(hours[day]) : copy(ctx, 'admin.hoursClosed'),
          command: 'form hours-set ' + day,
        })),
        kind,
      );
    }
    case 'holidays': {
      const { rows } = await ctx.db.query<{ date: string; note: string | null }>(
        "SELECT to_char(date,'YYYY-MM-DD') AS date,note FROM holidays WHERE date >= $1 ORDER BY date",
        [ctx.today],
      );
      return list(
        ctx,
        copy(ctx, 'admin.holidays'),
        [
          button(ctx, 'admin.holidayAdd', 'form holiday-add'),
          ...rows.map((row) => ({
            title: row.date,
            description: row.note ?? copy(ctx, 'admin.holidayRemove'),
            command: 'holiday-remove ' + row.date,
          })),
        ],
        kind,
        page,
      );
    }
    case 'copy':
      if (!ctx.config.languages.enabled.some((language) => language === subject)) {
        return list(
          ctx,
          copy(ctx, 'admin.copy'),
          [...new Set(ctx.config.languages.enabled)].map((language) => ({
            title: language === 'en' ? 'English' : 'हिन्दी',
            command: 'copy ' + language,
          })),
          kind,
        );
      }
      return list(
        ctx,
        copy(ctx, 'admin.copy') + ' · ' + subject,
        Object.entries(fields).map(([field, key]) =>
          button(ctx, key, 'form copy-set ' + subject + ' ' + field),
        ),
        kind,
      );
    case 'staff': {
      const { rows } = await ctx.db.query<Staff>(
        "SELECT id,phone,role FROM users WHERE role IN ('owner','manager','staff') AND phone IS NOT NULL ORDER BY role,phone",
      );
      return list(
        ctx,
        copy(ctx, 'admin.staff'),
        [
          button(ctx, 'admin.staffAdd', 'form staff-set'),
          ...rows
            .filter((row) => row.role !== 'owner')
            .map((row) => ({
              title: row.phone,
              description: copy(
                ctx,
                row.role === 'manager' ? 'admin.roleManager' : 'admin.roleStaff',
              ),
              command: 'staff-member ' + row.phone,
            })),
        ],
        kind,
        page,
      );
    }
    case 'staff-member': {
      const staff = await getStaff(ctx, subject);
      if (!staff || staff.role === 'customer') return message(ctx, 'admin.empty');
      if (staff.role === 'owner') return message(ctx, 'admin.ownerProtected');
      return list(
        ctx,
        staff.phone,
        [
          button(ctx, 'admin.roleManager', 'staff-set ' + staff.phone + ' manager'),
          button(ctx, 'admin.roleStaff', 'staff-set ' + staff.phone + ' staff'),
          button(ctx, 'admin.staffRemove', 'staff-remove ' + staff.phone),
        ],
        kind,
      );
    }
    default:
      return message(ctx, 'admin.invalid');
  }
}

export async function proposePrice(ctx: Admin, key: string, value: number): Promise<Screen> {
  const row = await price(ctx, key);
  if (!row) return message(ctx, 'admin.empty');
  return preview(
    ctx,
    compare(ctx, formatLitres(row.litres), formatRupees(row.price), formatRupees(value)),
    { type: 'price', id: Number(row.id), value, previous: row.price },
  );
}

export function proposeArea(
  ctx: Admin,
  name: string,
  surcharge: number,
  pincodes: string[],
): Screen {
  return preview(
    ctx,
    [name, formatRupees(surcharge), pincodes.join(', ')].filter(Boolean).join('\n'),
    { type: 'areaAdd', name, surcharge, pincodes },
  );
}

export async function proposeAreaEdit(
  ctx: Admin,
  id: number,
  field: 'name' | 'active' | 'surcharge',
  value: string | boolean | number,
) {
  const row = await getArea(ctx, id);
  if (!row?.active) return message(ctx, 'admin.empty');
  const previous = row[field];
  const title =
    field === 'active'
      ? row.name + ' · ' + copy(ctx, 'admin.areaRemove')
      : compare(
          ctx,
          row.name,
          field === 'surcharge' ? formatRupees(Number(previous)) : String(previous),
          field === 'surcharge' ? formatRupees(Number(value)) : String(value),
        );
  return preview(ctx, title, { type: 'areaEdit', id, field, value, previous });
}

export async function proposeHours(ctx: Admin, day: Day, value: string): Promise<Screen> {
  const previous = hoursValue((await getHours(ctx))[day]);
  return preview(ctx, compare(ctx, copy(ctx, weekdays[day]), previous, value), {
    type: 'hours',
    day,
    value,
    previous,
  });
}

export async function proposeCopy(
  ctx: Admin,
  language: Language,
  field: CopyField,
  value: string | null,
): Promise<Screen> {
  const previous = (await getCopy(ctx))[language]?.[field] ?? null;
  const fallback = copy(ctx, 'admin.defaultCopy');
  return preview(
    ctx,
    compare(ctx, copy(ctx, fields[field]), previous ?? fallback, value ?? fallback),
    { type: 'copy', language, field, value, previous },
  );
}

export async function proposeStaff(
  ctx: Admin,
  phone: string,
  value: 'customer' | 'manager' | 'staff',
): Promise<Screen> {
  const old = await getStaff(ctx, phone);
  if (old?.role === 'owner') return message(ctx, 'admin.ownerProtected');
  if (value === 'customer' && (!old || old.role === 'customer')) return message(ctx, 'admin.empty');
  const role = copy(
    ctx,
    value === 'manager'
      ? 'admin.roleManager'
      : value === 'staff'
        ? 'admin.roleStaff'
        : 'admin.staffRemove',
  );
  return preview(ctx, phone + ' · ' + role, {
    type: 'staff',
    phone,
    value,
    previous: old?.role ?? null,
  });
}

export async function applyCatalogue(ctx: Admin, change: CatalogueChange): Promise<Screen> {
  const stale = () => message(ctx, 'admin.stale');
  switch (change.type) {
    case 'price': {
      const row = await price(ctx, String(change.id));
      if (!row || row.price !== change.previous) return stale();
      await ctx.db.query('UPDATE products SET price=$2 WHERE id=$1', [change.id, change.value]);
      await audit(
        ctx,
        'set_price',
        'product',
        change.id,
        { price: row.price },
        { price: change.value },
      );
      break;
    }
    case 'areaAdd': {
      const {
        rows: [row],
      } = await ctx.db.query<{ id: string }>(
        'INSERT INTO areas (name,pincodes,surcharge) VALUES($1,$2,$3) ON CONFLICT (lower(name))' +
          ' DO UPDATE SET active=true,pincodes=excluded.pincodes,surcharge=excluded.surcharge' +
          ' WHERE NOT areas.active RETURNING id',
        [change.name, change.pincodes, change.surcharge],
      );
      if (!row) return stale();
      await audit(ctx, 'activate', 'area', row.id, null, {
        active: true,
        surcharge: change.surcharge,
      });
      break;
    }
    case 'areaEdit': {
      const row = await getArea(ctx, change.id);
      if (!row?.active || row[change.field] !== change.previous) return stale();
      if (change.field === 'name') {
        const conflict = await ctx.db.query(
          'SELECT 1 FROM areas WHERE lower(name)=lower($1) AND id<>$2',
          [change.value, row.id],
        );
        if (conflict.rowCount) return stale();
      }
      // The field is from the closed union in Change; each SQL identifier is fixed here.
      const columns = { name: 'name', active: 'active', surcharge: 'surcharge' } as const;
      await ctx.db.query('UPDATE areas SET ' + columns[change.field] + '=$2 WHERE id=$1', [
        row.id,
        change.value,
      ]);
      await audit(
        ctx,
        'set_' + change.field,
        'area',
        row.id,
        change.field === 'name' ? null : { value: change.previous },
        change.field === 'name' ? null : { value: change.value },
      );
      break;
    }
    case 'hours': {
      const current = { ...(await getHours(ctx)) };
      if (hoursValue(current[change.day]) !== change.previous) return stale();
      const [open, close] = change.value.split('-');
      if (open && close) current[change.day] = { open, close };
      else delete current[change.day];
      await put(ctx, 'hours', current);
      await audit(
        ctx,
        'set_hours',
        'settings',
        change.day,
        { value: change.previous },
        { value: change.value },
      );
      break;
    }
    case 'copy': {
      const current = { ...(await getCopy(ctx)) };
      const language = { ...current[change.language] };
      if ((language[change.field] ?? null) !== change.previous) return stale();
      if (change.value === null) delete language[change.field];
      else language[change.field] = change.value;
      current[change.language] = language;
      await put(ctx, 'bot_copy', current);
      await audit(
        ctx,
        'set_copy',
        'settings',
        change.language + '.' + change.field,
        { customized: change.previous !== null },
        { customized: change.value !== null },
      );
      break;
    }
    case 'staff': {
      const old = await getStaff(ctx, change.phone);
      if (old?.role === 'owner') return message(ctx, 'admin.ownerProtected');
      if ((old?.role ?? null) !== change.previous) return stale();
      const {
        rows: [row],
      } = await ctx.db.query<{ id: string }>(
        'INSERT INTO users (phone,role) VALUES($1,$2) ON CONFLICT(phone) DO UPDATE' +
          " SET role=excluded.role,customer_test_mode=false WHERE users.role<>'owner' RETURNING id",
        [change.phone, change.value],
      );
      if (!row) return message(ctx, 'admin.ownerProtected');
      if (change.value === 'customer') {
        await ctx.db.query('DELETE FROM admin_sessions WHERE user_id=$1', [row.id]);
      }
      await audit(ctx, 'set_role', 'user', row.id, old ? { role: old.role } : null, {
        role: change.value,
      });
      break;
    }
  }
  return message(ctx, 'admin.saved');
}
