// Lets `node --test web/test` work on Node >= 21 too, where the CLI argument is treated as a
// module path (directory -> index.js) instead of a directory to scan. On Node 20 the runner scans
// the directory itself and runs every file, so this file then does nothing.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === here || entry === here + path.sep) {
  for (const f of readdirSync(here).filter((n) => n.endsWith('.test.mjs')).sort()) await import(pathToFileURL(path.join(here, f)).href);
}
