import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyBaseLogger } from 'fastify';

export interface ServerDeps {
  logger: FastifyBaseLogger;
  /** Resolves if the database answers. */
  checkDatabase: () => Promise<unknown>;
}

export function buildServer({ logger, checkDatabase }: ServerDeps) {
  const app = Fastify({
    loggerInstance: logger,
    genReqId: () => randomUUID(),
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

  return app;
}
