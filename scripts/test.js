// Vitest fails on Windows when the working directory has a lowercase drive letter ("d:\"),
// which some terminals use. Switch to the path as the file system spells it, then run Vitest.
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

process.chdir(realpathSync.native(process.cwd()));
await import(pathToFileURL(resolve('node_modules/vitest/vitest.mjs')).href);
