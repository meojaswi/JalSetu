import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ConfigError } from './load.js';

const envSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  CONFIG_PATH: z.string().min(1),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  WHATSAPP_API_VERSION: z
    .string()
    .regex(/^v[0-9]+\.[0-9]+$/)
    .optional(),
  WHATSAPP_APP_SECRET: z.string().min(1).optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().min(1).optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().min(1).optional(),
});

export type Env = z.output<typeof envSchema>;

/** Secrets arrive as systemd credentials in production (D-015) and as variables locally. */
function readSecret(source: NodeJS.ProcessEnv, name: string): string | undefined {
  const directory = source.CREDENTIALS_DIRECTORY;
  if (directory) {
    try {
      return readFileSync(join(directory, name.toLowerCase()), 'utf8').trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return source[name];
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse({
    ...source,
    DATABASE_URL: readSecret(source, 'DATABASE_URL'),
    WHATSAPP_APP_SECRET: readSecret(source, 'WHATSAPP_APP_SECRET'),
    WHATSAPP_VERIFY_TOKEN: readSecret(source, 'WHATSAPP_VERIFY_TOKEN'),
    WHATSAPP_ACCESS_TOKEN: readSecret(source, 'WHATSAPP_ACCESS_TOKEN'),
  });
  if (!result.success) {
    throw new ConfigError(`Environment is invalid:\n${z.prettifyError(result.error)}`);
  }
  const whatsapp = [
    result.data.WHATSAPP_API_VERSION,
    result.data.WHATSAPP_APP_SECRET,
    result.data.WHATSAPP_VERIFY_TOKEN,
    result.data.WHATSAPP_ACCESS_TOKEN,
  ];
  if (whatsapp.some(Boolean) && !whatsapp.every(Boolean)) {
    throw new ConfigError(
      'Set WHATSAPP_API_VERSION, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN and WHATSAPP_ACCESS_TOKEN together.',
    );
  }
  return result.data;
}
