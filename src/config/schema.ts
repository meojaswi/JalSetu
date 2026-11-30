import { z } from 'zod';

export const LANGUAGES = ['en', 'hi'] as const;
export type Language = (typeof LANGUAGES)[number];

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAYS)[number];

const text = z.string().trim().min(1);
const rupees = z.int().min(0);
const minutes = z.int().min(0);
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/, 'use E.164 format, e.g. +919876543210');
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use 24-hour HH:MM');

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Expands keys such as "mon-sat" into single days. Returns null for an unknown key. */
export function expandDayKey(key: string): Day[] | null {
  const [from, to = from, ...rest] = key.split('-');
  const start = DAYS.indexOf(from as Day);
  const end = DAYS.indexOf(to as Day);
  if (rest.length > 0 || start < 0 || end < start) return null;
  return DAYS.slice(start, end + 1);
}

/** A record keyed by day or day range, normalised to one entry per day. */
function byDay<T extends z.ZodType>(value: T) {
  return z.record(z.string(), value).transform((record, ctx) => {
    const result: Partial<Record<Day, z.output<T>>> = {};
    for (const [key, entry] of Object.entries(record)) {
      const days = expandDayKey(key);
      if (!days) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'unknown day or day range' });
        continue;
      }
      for (const day of days) {
        if (day in result) {
          ctx.addIssue({ code: 'custom', path: [key], message: `${day} is defined twice` });
        }
        result[day] = entry;
      }
    }
    return result;
  });
}

const openingHours = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM-HH:MM')
  .transform((value) => {
    const [open = '', close = ''] = value.split('-');
    return { open, close };
  })
  .refine((h) => h.open < h.close, 'closing time must be after opening time');

const slotTemplate = z
  .tuple([clock, clock, z.int().min(1)])
  .refine(([start, end]) => start < end, 'slot end must be after its start')
  .transform(([start, end, capacity]) => ({ start, end, capacity }));

const botCopy = z.strictObject({
  greeting: text.optional(),
  closed_message: text.optional(),
  cancellation_policy: text.optional(),
  confirmation_note: text.optional(),
  holiday_message: text.optional(),
});

function findDuplicate(values: (string | number)[]): string | number | undefined {
  return values.find((value, index) => values.indexOf(value) !== index);
}

export const configSchema = z
  .strictObject({
    config_version: z.literal(1),
    business: z.strictObject({
      name: text,
      code: z.string().regex(/^[A-Z]{2,6}$/, 'use 2 to 6 capital letters'),
      timezone: z.string().refine(isTimeZone, 'unknown time zone'),
      currency: z.literal('INR'),
      contact_phone: phone,
      address: text.optional(),
      privacy_notice_url: z.url({ protocol: /^https$/ }),
    }),
    whatsapp: z.strictObject({
      phone_number_id: text,
      waba_id: text,
      template_languages: z.array(z.enum(LANGUAGES)).min(1).optional(),
    }),
    roles: z.strictObject({
      owners: z.array(phone).min(1),
      managers: z.array(phone).default([]),
      staff: z.array(phone).default([]),
    }),
    languages: z.strictObject({
      default: z.enum(LANGUAGES),
      enabled: z.array(z.enum(LANGUAGES)).min(1),
    }),
    conversation: z
      .strictObject({
        session_timeout_minutes: z.int32().positive().default(30),
        handoff_minutes: z.int32().positive().default(60),
      })
      .default({ session_timeout_minutes: 30, handoff_minutes: 60 }),
    products: z
      .array(
        z.strictObject({
          id: text,
          litres: z.int().positive(),
          label: text.optional(),
          price: rupees.positive(),
        }),
      )
      .min(1),
    areas: z
      .array(
        z.strictObject({
          name: text,
          pincodes: z.array(z.string().regex(/^[1-9]\d{5}$/, 'use a 6-digit pincode')).default([]),
          aliases: z.array(text).default([]),
          surcharge: rupees.default(0),
        }),
      )
      .min(1),
    hours: byDay(openingHours),
    holidays: z.array(z.strictObject({ date: z.iso.date(), note: text.optional() })).default([]),
    slots: z.strictObject({
      template: byDay(z.array(slotTemplate)),
      booking_window_days: z.int().min(1).max(60).default(7),
      cutoff_minutes: minutes.default(60),
      hold_minutes: minutes.default(5),
    }),
    booking: z.strictObject({
      confirmation_mode: z.enum(['auto', 'manual']).default('auto'),
      manual_expiry_minutes: minutes.positive().default(30),
      cancel_before_minutes: minutes.default(120),
      reschedule_before_minutes: minutes.default(120),
      max_reschedules: z.int().min(0).default(2),
      max_active_per_customer: z.int().min(1).default(3),
      max_per_customer_per_slot: z.int().min(1).default(1),
      same_day_allowed: z.boolean().default(true),
      same_day_cutoff: clock.optional(),
    }),
    notifications: z.strictObject({
      reminders_minutes_before: z.array(z.int32().positive()).default([60]),
      daily_summary_time: clock.optional(),
    }),
    payments: z.strictObject({ modes: z.array(z.enum(['cash', 'upi_on_delivery'])).min(1) }),
    features: z.strictObject({ human_handoff: z.boolean().default(true) }),
    bot_copy: z.partialRecord(z.enum(LANGUAGES), botCopy).default({}),
  })
  .superRefine((config, ctx) => {
    const fail = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });

    if (!config.languages.enabled.includes(config.languages.default)) {
      fail(['languages', 'default'], 'default language must be listed in enabled');
    }

    const { owners, managers, staff } = config.roles;
    const phoneTwice = findDuplicate([...owners, ...managers, ...staff]);
    if (phoneTwice) fail(['roles'], `${phoneTwice} is listed more than once`);

    const idTwice = findDuplicate(config.products.map((p) => p.id));
    if (idTwice) fail(['products'], `duplicate product id ${idTwice}`);
    const litresTwice = findDuplicate(config.products.map((p) => p.litres));
    if (litresTwice) fail(['products'], `two products have ${litresTwice} litres`);

    const areaTwice = findDuplicate(config.areas.map((a) => a.name.toLowerCase()));
    if (areaTwice) fail(['areas'], `duplicate area name ${areaTwice}`);

    for (const day of DAYS) {
      const slots = config.slots.template[day] ?? [];
      const hours = config.hours[day];
      const timeTwice = findDuplicate(slots.map((s) => `${s.start}-${s.end}`));
      if (timeTwice) fail(['slots', 'template', day], `slot ${timeTwice} is listed twice`);
      for (const slot of slots) {
        if (!hours || slot.start < hours.open || slot.end > hours.close) {
          fail(
            ['slots', 'template', day],
            `slot ${slot.start}-${slot.end} is outside operating hours`,
          );
        }
      }
    }
  });

export type ClientConfig = z.output<typeof configSchema>;
