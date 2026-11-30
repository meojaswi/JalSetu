import { loadEnv } from '../config/env.js';
import { loadConfig } from '../config/load.js';
import { createPool } from '../db/pool.js';
import { seed } from '../db/seed.js';

// --force overwrites changes the supplier made from WhatsApp (D-031).
const force = process.argv.includes('--force');
const env = loadEnv();
const config = loadConfig(env.CONFIG_PATH);
const pool = createPool(env.DATABASE_URL, console.error);
try {
  console.log(await seed(pool, config, { force }));
} finally {
  await pool.end();
}
