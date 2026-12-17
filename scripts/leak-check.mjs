// Fails when browser bundles contain the iSnap SDK, the API host or a key
// prefix (spec §8). Run after `next build`.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = '.next/static';
const NEEDLES = ['@isnap/sdk', 'api.isnap.ai', 'isnap_live_', 'isnap_test_', 'ISnapClient'];

if (!existsSync(ROOT)) {
  console.error(`leak-check: ${ROOT} not found. Run "npm run build" first.`);
  process.exit(1);
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

const hits = [];
let scanned = 0;
for (const file of walk(ROOT)) {
  if (!/\.(js|mjs|css|html|json|map)$/.test(file)) continue;
  scanned += 1;
  const text = readFileSync(file, 'utf8');
  for (const needle of NEEDLES) if (text.includes(needle)) hits.push(`${file}: ${needle}`);
}

if (hits.length > 0) {
  console.error('leak-check: server-only strings found in browser bundles:\n' + hits.join('\n'));
  process.exit(1);
}
console.log(`leak-check: ${scanned} browser files clean.`);
