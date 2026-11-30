import type { Language } from '../config/schema.js';

const locales: Record<Language, string> = { en: 'en-IN', hi: 'hi-IN' };
const indianNumber = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** 150000 -> "₹1,50,000" */
export function formatRupees(amount: number): string {
  return `₹${indianNumber.format(amount)}`;
}

/** 10000 -> "10,000 L" */
export function formatLitres(litres: number): string {
  return `${indianNumber.format(litres)} L`;
}

/** Formats an instant as a calendar date in the client's time zone. */
export function formatDate(instant: Date, language: Language, timeZone: string): string {
  return new Intl.DateTimeFormat(locales[language], {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone,
  }).format(instant);
}
