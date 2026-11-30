import { loadEnv } from './config/env.js';
import { ConfigError, loadConfig } from './config/load.js';
import { migrate } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { seed } from './db/seed.js';
import { buildServer } from './http/server.js';
import { createLogger } from './logging/logger.js';

async function main(): Promise<void> {
  // Validate everything before touching the database or opening a port.
  const env = loadEnv();
  const config = loadConfig(env.CONFIG_PATH);
  const logger = createLogger(env.LOG_LEVEL);

  const applied = await migrate(env.DATABASE_URL, (message) => logger.debug(message));
  logger.info({ applied }, 'migrations up to date');

  const pool = createPool(env.DATABASE_URL, (error) =>
    logger.error({ err: error }, 'database connection error'),
  );
  logger.info({ result: await seed(pool, config) }, 'seed finished');

  const app = buildServer({ logger, checkDatabase: () => pool.query('SELECT 1') });
  await app.listen({ host: env.HOST, port: env.PORT });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      logger.info({ signal }, 'shutting down');
      void app
        .close()
        .then(() => pool.end())
        .then(() => process.exit(0));
    });
  }
}

main().catch((error: unknown) => {
  // A config mistake needs a readable message, not a stack trace.
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
});
