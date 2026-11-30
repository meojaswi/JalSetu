import type pg from 'pg';
import type { ClientConfig } from '../config/schema.js';
import { withTransaction } from './pool.js';

export type SeedResult = 'seeded' | 'skipped';

/**
 * Copies supplier-editable values from config into the database (D-031).
 * Runs once. With `force`, config overwrites whatever the supplier changed.
 */
export async function seed(
  pool: pg.Pool,
  config: ClientConfig,
  options: { force?: boolean } = {},
): Promise<SeedResult> {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('jalsetu.seed'))`);
    const marker = await client.query(`SELECT 1 FROM settings WHERE key = 'seed'`);
    if (marker.rowCount && !options.force) return 'skipped';

    await seedProducts(client, config);
    await seedAreas(client, config);
    await seedRoles(client, config);

    await client.query('DELETE FROM holidays');
    for (const holiday of config.holidays) {
      await client.query(
        `INSERT INTO holidays (date, note) VALUES ($1, $2) ON CONFLICT (date) DO NOTHING`,
        [holiday.date, holiday.note ?? null],
      );
    }

    await putSetting(client, 'hours', config.hours);
    await putSetting(client, 'bot_copy', config.bot_copy);
    await putSetting(client, 'seed', { config_version: config.config_version });
    return 'seeded';
  });
}

async function seedProducts(client: pg.PoolClient, config: ClientConfig): Promise<void> {
  await client.query('UPDATE products SET active = false');
  for (const product of config.products) {
    await client.query(
      `INSERT INTO products (config_key, litres, label, price) VALUES ($1, $2, $3, $4)
       ON CONFLICT (config_key) DO UPDATE
       SET litres = excluded.litres, label = excluded.label, price = excluded.price, active = true`,
      [product.id, product.litres, product.label ?? null, product.price],
    );
  }
}

async function seedAreas(client: pg.PoolClient, config: ClientConfig): Promise<void> {
  await client.query('UPDATE areas SET active = false');
  for (const area of config.areas) {
    await client.query(
      `INSERT INTO areas (name, pincodes, aliases, surcharge) VALUES ($1, $2, $3, $4)
       ON CONFLICT (lower(name)) DO UPDATE
       SET name = excluded.name, pincodes = excluded.pincodes, aliases = excluded.aliases,
           surcharge = excluded.surcharge, active = true`,
      [area.name, area.pincodes, area.aliases, area.surcharge],
    );
  }
}

async function seedRoles(client: pg.PoolClient, config: ClientConfig): Promise<void> {
  await client.query(
    `UPDATE users SET role = 'customer', customer_test_mode = false WHERE role <> 'customer'`,
  );
  const groups = [
    ['owner', config.roles.owners],
    ['manager', config.roles.managers],
    ['staff', config.roles.staff],
  ] as const;
  for (const [role, phones] of groups) {
    for (const phone of phones) {
      await client.query(
        `INSERT INTO users (phone, role) VALUES ($1, $2)
         ON CONFLICT (phone) DO UPDATE SET role = excluded.role`,
        [phone, role],
      );
    }
  }
}

async function putSetting(client: pg.PoolClient, key: string, value: unknown): Promise<void> {
  await client.query(
    `INSERT INTO settings (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE
     SET value = excluded.value, updated_by = NULL, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
}
