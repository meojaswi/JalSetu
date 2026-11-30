import type pg from 'pg';
import { dayOfWeek, localDate, localTime } from '../booking/time.js';
import type { ClientConfig, Language } from '../config/schema.js';
import { formatLitres, formatRupees } from '../i18n/format.js';
import { t, type MessageKey } from '../i18n/index.js';
import type { NotificationOptions } from '../notifications/outbox.js';

export type Step = 'onboarding_language' | 'name' | 'menu' | 'more' | 'language';

interface Option {
  id: string;
  title: string;
  description?: string;
}

export type CustomerReply = (
  | { type: 'text'; text: string }
  | { type: 'buttons'; text: string; options: Option[] }
  | { type: 'list'; text: string; button: string; options: Option[] }
) & { notification?: NotificationOptions };

type Action =
  'book' | 'bookings' | 'more' | 'status' | 'prices' | 'areas' | 'contact' | 'language' | 'menu';

type Choice = { value: Action; label: MessageKey } | { value: Language; title: string };

const menu: Choice[] = [
  { value: 'book', label: 'menu.book' },
  { value: 'bookings', label: 'menu.myBookings' },
  { value: 'more', label: 'menu.more' },
];
const more: Choice[] = [
  { value: 'status', label: 'menu.checkStatus' },
  { value: 'prices', label: 'menu.prices' },
  { value: 'areas', label: 'menu.areas' },
  { value: 'contact', label: 'menu.talk' },
];
const back: Choice = { value: 'menu', label: 'menu.back' };
const languageNames: Record<Language, string> = { en: 'English', hi: 'हिन्दी' };

export function hasLanguageChoice(config: ClientConfig): boolean {
  return config.languages.enabled.some((language) => language !== config.languages.default);
}

export function choicesFor(config: ClientConfig, step: Step): Choice[] {
  switch (step) {
    case 'menu':
      return menu;
    case 'more':
      return hasLanguageChoice(config)
        ? [...more, { value: 'language', label: 'menu.language' }, back]
        : [...more, back];
    case 'onboarding_language':
    case 'language': {
      const options: Choice[] = [...new Set(config.languages.enabled)].map((value) => ({
        value,
        title: languageNames[value],
      }));
      if (step === 'language') options.push(back);
      return options;
    }
    case 'name':
      return [];
  }
}

export function choiceId(flowId: string, step: string, value: string): string {
  return `${flowId}:${step}:${value}`;
}

interface MenuSettings {
  holiday: boolean;
  hours: ClientConfig['hours'] | null;
  copy: ClientConfig['bot_copy'] | null;
}

async function showMainMenu(
  client: pg.PoolClient,
  config: ClientConfig,
  language: Language,
  options: Option[],
  now: Date,
): Promise<CustomerReply[]> {
  const {
    rows: [settings],
  } = await client.query<MenuSettings>(
    `SELECT EXISTS (SELECT 1 FROM holidays WHERE date = $1::date) AS holiday,
       (SELECT value FROM settings WHERE key = 'hours') AS hours,
       (SELECT value FROM settings WHERE key = 'bot_copy') AS copy`,
    [localDate(now, config.business.timezone)],
  );
  const replies: CustomerReply[] = [];
  const copy = (settings?.copy ?? config.bot_copy)[language];
  const timeZone = config.business.timezone;
  const day = dayOfWeek(localDate(now, timeZone));
  const time = localTime(now, timeZone);
  const hours = (settings?.hours ?? config.hours)[day];
  if (settings?.holiday) {
    replies.push({ type: 'text', text: copy?.holiday_message ?? t(language, 'menu.holiday') });
  } else if (!hours || time < hours.open || time >= hours.close) {
    replies.push({ type: 'text', text: copy?.closed_message ?? t(language, 'menu.closed') });
  }
  const greeting =
    copy?.greeting ?? t(language, 'menu.greeting', { business: config.business.name });
  replies.push({ type: 'buttons', text: greeting, options });
  return replies;
}

export async function showStep(
  client: pg.PoolClient,
  config: ClientConfig,
  step: Step,
  language: Language,
  flowId: string,
  now: Date,
): Promise<CustomerReply[]> {
  const options = choicesFor(config, step).map((choice) => ({
    id: choiceId(flowId, step, choice.value),
    title: 'label' in choice ? t(language, choice.label) : choice.title,
  }));
  switch (step) {
    case 'onboarding_language':
    case 'language':
      return [{ type: 'buttons', text: t(language, 'customer.chooseLanguage'), options }];
    case 'name':
      return [
        {
          type: 'text',
          text: t(language, 'customer.askName', { url: config.business.privacy_notice_url }),
        },
      ];
    case 'menu':
      return showMainMenu(client, config, language, options, now);
    case 'more':
      return [
        {
          type: 'list',
          text: t(language, 'menu.more'),
          button: t(language, 'menu.chooseOption'),
          options,
        },
      ];
  }
}

export async function showPrices(
  client: pg.PoolClient,
  language: Language,
): Promise<CustomerReply[]> {
  const { rows } = await client.query<{ litres: number; price: number }>(
    'SELECT litres, price FROM products WHERE active ORDER BY litres, id',
  );
  if (rows.length === 0) return [{ type: 'text', text: t(language, 'customer.noPrices') }];
  const lines = rows.map(({ litres, price }) =>
    t(language, 'customer.priceRow', {
      quantity: formatLitres(litres),
      price: formatRupees(price),
    }),
  );
  return [{ type: 'text', text: [t(language, 'customer.prices'), ...lines].join('\n') }];
}

export async function showAreas(
  client: pg.PoolClient,
  language: Language,
): Promise<CustomerReply[]> {
  const { rows } = await client.query<{ name: string; surcharge: number }>(
    'SELECT name, surcharge FROM areas WHERE active ORDER BY name, id',
  );
  if (rows.length === 0) return [{ type: 'text', text: t(language, 'customer.noAreas') }];
  const lines = rows.map(({ name, surcharge }) =>
    surcharge === 0
      ? t(language, 'customer.areaRow', { area: name })
      : t(language, 'customer.areaSurchargeRow', {
          area: name,
          surcharge: formatRupees(surcharge),
        }),
  );
  return [{ type: 'text', text: [t(language, 'customer.areas'), ...lines].join('\n') }];
}
