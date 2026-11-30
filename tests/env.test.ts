import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';

const base = { CONFIG_PATH: 'config/sample.yaml' };

describe('environment', () => {
  it('applies defaults', () => {
    const env = loadEnv({ ...base, DATABASE_URL: 'postgres://u:p@localhost/db' });
    expect(env).toMatchObject({ HOST: '127.0.0.1', PORT: 3000, LOG_LEVEL: 'info' });
  });

  it('names the missing variable', () => {
    expect(() => loadEnv(base)).toThrow(/DATABASE_URL/);
  });

  it('prefers a systemd credential over a variable', () => {
    const directory = mkdtempSync(join(tmpdir(), 'jalsetu-cred-'));
    try {
      writeFileSync(join(directory, 'database_url'), 'postgres://u:secret@localhost/real\n');
      const env = loadEnv({
        ...base,
        CREDENTIALS_DIRECTORY: directory,
        DATABASE_URL: 'postgres://u:p@localhost/other',
      });
      expect(env.DATABASE_URL).toBe('postgres://u:secret@localhost/real');
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});
