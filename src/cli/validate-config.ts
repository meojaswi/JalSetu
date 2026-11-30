import { loadConfig } from '../config/load.js';

const path = process.argv[2] ?? process.env.CONFIG_PATH;
if (!path) {
  console.error('Usage: npm run config:validate -- <path to config.yaml>');
  process.exit(2);
}

try {
  const config = loadConfig(path);
  console.log(`OK: ${path} is valid (${config.business.name})`);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
