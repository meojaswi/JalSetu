import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load.js';
import { migrate } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { seed } from '../src/db/seed.js';
import { adminUrl, createTestDatabase } from './helpers/database.js';

describe.skipIf(!adminUrl)('database', () => {
  const config = loadConfig('config/sample.yaml');
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let pool: pg.Pool;
  let firstRun: string[];

  beforeAll(async () => {
    database = await createTestDatabase();
    firstRun = await migrate(database.url);
    pool = createPool(database.url, console.error);
  });

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  const one = async (sql: string) => (await pool.query(sql)).rows[0] as Record<string, unknown>;

  it('migrates once', async () => {
    expect(firstRun).toEqual([
      '001_initial',
      '002_customer_flows',
      '003_supplier_admin',
      '004_notifications',
    ]);
    expect(await migrate(database.url)).toEqual([]);
  });

  it('creates every entity in PRD section 14', async () => {
    const { rows } = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    expect(rows.map((r) => r.table_name)).toEqual(
      expect.arrayContaining([
        'users',
        'addresses',
        'areas',
        'products',
        'slots',
        'bookings',
        'booking_events',
        'conversations',
        'inbound_messages',
        'outbound_messages',
        'settings',
        'holidays',
        'audit_log',
      ]),
    );
  });

  it('seeds once even when two processes start together', async () => {
    const results = await Promise.all([seed(pool, config), seed(pool, config)]);
    expect(results.sort()).toEqual(['seeded', 'skipped']);
    expect(await one('SELECT count(*)::int AS n FROM products')).toEqual({ n: 2 });
    expect(await one(`SELECT role FROM users WHERE phone = '+919000000001'`)).toEqual({
      role: 'owner',
    });
  });

  it('keeps supplier changes on redeploy and overwrites them only when forced', async () => {
    await pool.query(`UPDATE products SET price = 999 WHERE config_key = 'q5k'`);
    await pool.query(`INSERT INTO areas (name) VALUES ('Added from chat')`);
    const price = `SELECT price FROM products WHERE config_key = 'q5k'`;
    const added = `SELECT active FROM areas WHERE name = 'Added from chat'`;

    expect(await seed(pool, config)).toBe('skipped');
    expect(await one(price)).toEqual({ price: 999 });

    expect(await seed(pool, config, { force: true })).toBe('seeded');
    expect(await one(price)).toEqual({ price: 900 });
    expect(await one(added)).toEqual({ active: false });
  });

  it('refuses an overbooked slot at the database level', async () => {
    await pool.query(
      `INSERT INTO slots (date, start_time, end_time, starts_at, ends_at, capacity, source)
       VALUES ('2027-01-01', '08:00', '10:00',
               '2027-01-01T02:30Z', '2027-01-01T04:30Z', 1, 'manual')`,
    );
    await expect(pool.query('UPDATE slots SET booked_count = 2')).rejects.toThrow(
      /slots_no_overbooking/,
    );
  });
});
