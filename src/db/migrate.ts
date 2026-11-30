import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

// Resolves to <project>/migrations from both src/db and dist/db.
const migrationsDir = fileURLToPath(new URL('../../migrations', import.meta.url));

/** Applies pending migrations and returns their names. */
export async function migrate(
  databaseUrl: string,
  log: (message: string) => void = () => {},
): Promise<string[]> {
  const applied = await runner({
    databaseUrl,
    dir: migrationsDir,
    direction: 'up',
    migrationsTable: 'pgmigrations',
    log,
  });
  return applied.map((migration) => migration.name);
}
