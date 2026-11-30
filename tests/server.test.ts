import { describe, expect, it } from 'vitest';
import { buildServer } from '../src/http/server.js';
import { createLogger, withCorrelation } from '../src/logging/logger.js';

describe('health endpoint', () => {
  it('returns 200 when the database answers', async () => {
    const app = buildServer({
      logger: createLogger('silent'),
      checkDatabase: () => Promise.resolve(),
    });
    const response = await app.inject('/health');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('returns 503 without leaking the error', async () => {
    const app = buildServer({
      logger: createLogger('silent'),
      checkDatabase: () => Promise.reject(new Error('password authentication failed')),
    });
    const response = await app.inject('/health');
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain('password');
  });
});

describe('logger', () => {
  it('adds correlation ids and hides personal data', () => {
    const lines: string[] = [];
    const logger = createLogger('info', { write: (line: string) => void lines.push(line) });
    withCorrelation(logger, { messageId: 'wamid.1' }).info(
      { phone: '+919000000001', user: { name: 'Priya' } },
      'received',
    );
    expect(lines[0]).toContain('wamid.1');
    expect(lines[0]).not.toContain('+919000000001');
    expect(lines[0]).not.toContain('Priya');
  });
});
