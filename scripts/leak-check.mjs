// Fails when browser bundles contain the iSnap SDK, the API host or a key
// prefix (spec §8): the Next build (.next/static, run after `next build`) and
// the built UI every other version serves (kit/ui, from `npm run build:spa`).
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOTS = ['.next/static', 'kit/ui'];
const NEEDLES = ['@isnap/sdk', 'api.isnap.ai', 'isnap_live_', 'isnap_test_', 'ISnapClient'];

for (const root of ROOTS) {
  if (!existsSync(root)) {
    console.error(`leak-check: ${root} not found. Run "npm run build" (and "npm run build:spa" for kit/ui) first.`);
    process.exit(1);
  }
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
for (const root of ROOTS) {
  for (const file of walk(root)) {
    if (!/\.(js|mjs|css|html|json|map|txt)$/.test(file)) continue;
    scanned += 1;
    const text = readFileSync(file, 'utf8');
    for (const needle of NEEDLES) if (text.includes(needle)) hits.push(`${file}: ${needle}`);
  }
}

if (hits.length > 0) {
  console.error('leak-check: server-only strings found in browser bundles:\n' + hits.join('\n'));
  process.exit(1);
}
console.log(`leak-check: ${scanned} browser files clean (${ROOTS.join(', ')}).`);
