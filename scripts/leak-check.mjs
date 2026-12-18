// Fails when browser bundles contain the iSnap SDK, the API host or a key
// prefix: the Next build (.next/static, run after `next build`) and the built
// UI every other version serves (kit/ui, from `npm run build:spa`). Also fails
// when a tracked text file cites a document that is not in the repository.
import { execFileSync } from 'node:child_process';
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

// Comments cite the rules of kit/PORTING.md (P-49, D-19), which every reader
// has. A section sign, or a code of one letter and a number in brackets or at
// the start of a comment, points to a document nobody outside can open.
const CITATION = /\u00a7|\([CIO]\d{1,2}[,) ]|(?:\/\/|\/\*\*?|^\s*\*|#|\bspec) [CIO]\d{1,2}\b|[ (]\[[MN]\]/;
const THIRD_PARTY = /^(kit\/ui\/|kit\/isnap\/openapi|.*package-lock\.json$)|\.(png|ico|jpe?g|webp|gif|mp4|m4a|caf|pdf)$/;
const cited = [];
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter((f) => f && !THIRD_PARTY.test(f) && existsSync(f));
for (const file of tracked) {
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (CITATION.test(line)) cited.push(`${file}:${i + 1}: ${line.trim().slice(0, 100)}`);
  });
}
if (cited.length > 0) {
  console.error('leak-check: these lines cite a document that is not in this repository (name a rule of kit/PORTING.md, or say it in words):\n' + cited.join('\n'));
  process.exit(1);
}
console.log(`leak-check: ${tracked.length} tracked files cite only what is here.`);
