import { BookingEngine, bookingJobs, generateSlots, policyFromConfig } from './booking/index.js';
import { createWhatsAppChannel } from './channel/index.js';
import { loadEnv } from './config/env.js';
import { ConfigError, loadConfig } from './config/load.js';
import { expireCustomerSessions } from './conversation/index.js';
import { migrate } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { seed } from './db/seed.js';
import { buildServer } from './http/server.js';
import { createLogger } from './logging/logger.js';
import { notificationJobs, notifyBookingStatus } from './notifications/index.js';
import { startScheduler } from './scheduler/index.js';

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

  const engine = new BookingEngine(pool, policyFromConfig(config));
  await generateSlots(pool, engine.policy, new Date());
  const channel =
    env.WHATSAPP_API_VERSION &&
    env.WHATSAPP_APP_SECRET &&
    env.WHATSAPP_VERIFY_TOKEN &&
    env.WHATSAPP_ACCESS_TOKEN
      ? createWhatsAppChannel(pool, config, {
          apiVersion: env.WHATSAPP_API_VERSION,
          appSecret: env.WHATSAPP_APP_SECRET,
          verifyToken: env.WHATSAPP_VERIFY_TOKEN,
          accessToken: env.WHATSAPP_ACCESS_TOKEN,
        })
      : undefined;
  const scheduler = startScheduler(
    [
      ...bookingJobs(
        pool,
        engine,
        logger,
        channel ? (db, booking) => notifyBookingStatus(db, config, booking) : undefined,
      ),
      ...(channel ? notificationJobs(pool, config) : []),
      {
        name: 'customer_sessions',
        everyMs: 60_000,
        runOnStart: true,
        run: async () => {
          const expired = await expireCustomerSessions(pool, config);
          const admin = await pool.query('DELETE FROM admin_sessions WHERE expires_at <= now()');
          return { expired, adminExpired: admin.rowCount };
        },
      },
      ...(channel?.jobs ?? []),
    ],
    logger,
  );

  const app = buildServer({
    logger,
    checkDatabase: () => pool.query('SELECT 1'),
    ...(channel ? { registerChannel: channel.register } : {}),
  });
  await app.listen({ host: env.HOST, port: env.PORT });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      logger.info({ signal }, 'shutting down');
      void app
        .close()
        .then(() => scheduler.stop())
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
