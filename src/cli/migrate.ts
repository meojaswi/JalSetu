import { loadEnv } from '../config/env.js';
import { migrate } from '../db/migrate.js';

const applied = await migrate(loadEnv().DATABASE_URL, console.log);
console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Nothing to apply');
