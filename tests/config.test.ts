/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { ConfigError, loadConfig, parseConfig } from '../src/config/load.js';

const sample = readFileSync('config/sample.yaml', 'utf8');

/** The sample config with one change applied. */
// Tests edit raw YAML on purpose, including invalid shapes.
function changed(change: (config: any) => void): string {
  const config: unknown = parse(sample);
  change(config);
  return stringify(config);
}

describe('client config', () => {
  it('accepts the sample and expands day ranges', () => {
    const config = parseConfig(sample);
    expect(config.hours.wed).toEqual({ open: '06:00', close: '19:00' });
    expect(config.slots.template.mon).toHaveLength(5);
    expect(config.slots.template.sun).toHaveLength(2);
    expect(config.areas[0]?.surcharge).toBe(0);
  });

  it.each<[string, Parameters<typeof changed>[0], RegExp]>([
    ['a misspelt key', (c) => (c.booking.max_reschedule = 2), /max_reschedule/],
    ['an unknown time zone', (c) => (c.business.timezone = 'Asia/Nowhere'), /time zone/],
    ['a phone without a +', (c) => (c.roles.owners = ['9000000001']), /E\.164/],
    ['no owner', (c) => (c.roles.owners = []), /owners/],
    ['one phone in two roles', (c) => (c.roles.staff = ['+919000000001']), /more than once/],
    ['a disabled default language', (c) => (c.languages.enabled = ['hi']), /default language/],
    ['a fractional price', (c) => (c.products[0].price = 900.5), /price/],
    ['a duplicate product', (c) => (c.products[1].id = 'q5k'), /duplicate product/],
    ['a duplicate area', (c) => (c.areas[1].name = 'WHITEFIELD'), /duplicate area/],
    ['an overlapping day range', (c) => (c.hours.sat = '06:00-10:00'), /defined twice/],
    ['an unknown day', (c) => (c.hours.funday = '06:00-10:00'), /unknown day/],
    ['reversed hours', (c) => (c.hours.sun = '12:00-06:00'), /after opening/],
    ['a reversed slot', (c) => (c.slots.template.sun = [['10:00', '08:00', 2]]), /after its start/],
    ['a slot outside hours', (c) => (c.slots.template.sun = [['13:00', '14:00', 2]]), /outside/],
    ['an impossible holiday', (c) => (c.holidays = [{ date: '2027-02-30' }]), /holidays/],
  ])('rejects %s', (_label, change, message) => {
    const source = changed(change);
    expect(() => parseConfig(source)).toThrow(ConfigError);
    expect(() => parseConfig(source)).toThrow(message);
  });

  it('reports broken YAML and a missing file readably', () => {
    expect(() => parseConfig('a: [')).toThrow(/not valid YAML/);
    expect(() => loadConfig('config/missing.yaml')).toThrow(/Cannot read config file/);
  });
});
