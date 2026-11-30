import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';
import { configSchema, type ClientConfig } from './schema.js';

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export function parseConfig(source: string, origin = 'config'): ClientConfig {
  let raw: unknown;
  try {
    raw = parse(source);
  } catch (error) {
    throw new ConfigError(`${origin} is not valid YAML:\n${(error as Error).message}`);
  }
  const result = configSchema.safeParse(raw);
  if (!result.success) {
    throw new ConfigError(`${origin} is invalid:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export function loadConfig(path: string): ClientConfig {
  let source: string;
  try {
    source = readFileSync(path, 'utf8');
  } catch (error) {
    throw new ConfigError(`Cannot read config file ${path}: ${(error as Error).message}`);
  }
  return parseConfig(source, path);
}
