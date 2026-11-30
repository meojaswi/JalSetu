import type { Language } from '../config/schema.js';
import { en, type Catalogue, type MessageKey } from './locales/en.js';
import { hi } from './locales/hi.js';

export type { MessageKey };
export const catalogues: Record<Language, Catalogue> = { en, hi };

export function t(
  language: Language,
  key: MessageKey,
  params: Record<string, string | number> = {},
): string {
  return catalogues[language][key].replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`Missing value "${name}" for message "${key}"`);
    return String(value);
  });
}
