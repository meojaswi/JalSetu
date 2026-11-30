import { pino, type DestinationStream, type Logger } from 'pino';

// Secrets and personal data must not reach the logs (PRD section 17, D-015).
const sensitive = [
  'phone',
  'name',
  'address',
  'payload',
  'token',
  'password',
  'databaseUrl',
  'connectionString',
];

export function createLogger(level: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      redact: {
        paths: [
          ...sensitive,
          ...sensitive.map((key) => `*.${key}`),
          'req.headers.authorization',
          'req.headers["x-hub-signature-256"]',
        ],
        censor: '[redacted]',
      },
    },
    destination,
  );
}

export interface Correlation {
  messageId?: string;
  bookingId?: string;
}

/** A child logger that tags every line with the ids needed to trace one event (T-10). */
export function withCorrelation(logger: Logger, ids: Correlation): Logger {
  return logger.child(ids);
}
