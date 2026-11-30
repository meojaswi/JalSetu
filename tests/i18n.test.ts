import { describe, expect, it } from 'vitest';
import { formatDate, formatLitres, formatRupees } from '../src/i18n/format.js';
import { catalogues, t, type MessageKey } from '../src/i18n/index.js';

const placeholders = (value: string) => (value.match(/\{\w+\}/g) ?? []).sort();

describe('messages', () => {
  it('uses the same keys and placeholders in every language', () => {
    const { en, hi } = catalogues;
    expect(Object.keys(hi).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en) as MessageKey[]) {
      expect(placeholders(hi[key]), key).toEqual(placeholders(en[key]));
    }
  });

  it('fills placeholders and refuses to send a missing one', () => {
    expect(t('en', 'menu.greeting', { business: 'Test Water' })).toContain('Test Water');
    expect(() => t('hi', 'menu.greeting')).toThrow(/business/);
  });
});

describe('Indian formatting', () => {
  it('groups digits in lakhs', () => {
    expect(formatRupees(1500)).toBe('₹1,500');
    expect(formatRupees(150000)).toBe('₹1,50,000');
    expect(formatLitres(10000)).toBe('10,000 L');
  });

  it('uses the client time zone for dates', () => {
    // 20:00 UTC on 4 December is already 5 December in India.
    const instant = new Date('2026-12-04T20:00:00Z');
    expect(formatDate(instant, 'en', 'Asia/Kolkata')).toMatch(/5 Dec/);
  });
});
