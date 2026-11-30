import { randomUUID } from 'node:crypto';
import pg from 'pg';

export const adminUrl = process.env.TEST_DATABASE_URL;

// CI must never pass by silently skipping the database tests.
if (!adminUrl && process.env.CI) throw new Error('TEST_DATABASE_URL is required in CI');

async function runAsAdmin(sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** A new empty database for one test file. */
export async function createTestDatabase() {
  const name = `jalsetu_test_${randomUUID().replaceAll('-', '')}`;
  await runAsAdmin(`CREATE DATABASE ${name}`);
  const url = new URL(adminUrl!);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: () => runAsAdmin(`DROP DATABASE ${name} WITH (FORCE)`),
  };
}
