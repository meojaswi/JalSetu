import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyBaseLogger } from 'fastify';

export interface ServerDeps {
  logger: FastifyBaseLogger;
  /** Resolves if the database answers. */
  checkDatabase: () => Promise<unknown>;
  registerChannel?: (app: ReturnType<typeof Fastify>) => void;
}

export function buildServer({ logger, checkDatabase, registerChannel }: ServerDeps) {
  const app = Fastify({
    loggerInstance: logger,
    genReqId: () => randomUUID(),
    logController: new Fastify.LogController({
      // The webhook verification token arrives in the URL query string.
      disableRequestLogging: (request) => request.url.startsWith('/webhook'),
    }),
  });

  app.get('/health', async (request, reply) => {
    try {
      await checkDatabase();
      return { status: 'ok' };
    } catch (error) {
      request.log.error({ err: error }, 'database health check failed');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  registerChannel?.(app);
  return app;
}
