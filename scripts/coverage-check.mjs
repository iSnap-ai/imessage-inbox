// Every iSnap route string used in lib/backend/isnap/** must be listed in
// docs/isnap-coverage.md (spec §9 static checks). Path parameters are
// compared as "{}", so `/v1/chats/${id}/read` matches `/v1/chats/{chat_id}/read`.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const CODE = 'lib/backend/isnap';
const DOC = 'docs/isnap-coverage.md';
const ROUTE = /\/v1(?:\/(?:\$\{[^}]*\}|\{[^}]*\}|[A-Za-z0-9_\-.]+))+/g;

const normalize = (route) =>
  route
    .replace(/\$\{[^}]*\}/g, '{}')
    .replace(/\{[^}]*\}/g, '{}')
    .replace(/[.]+$/, '')
    .replace(/\/+$/, '');

function* walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (/\.(ts|tsx)$/.test(name)) yield path;
  }
}

const used = new Map();
for (const file of walk(CODE)) {
  for (const match of readFileSync(file, 'utf8').matchAll(ROUTE)) {
    const route = normalize(match[0]);
    if (!used.has(route)) used.set(route, file);
  }
}

const doc = existsSync(DOC) ? readFileSync(DOC, 'utf8') : '';
const documented = new Set([...doc.matchAll(ROUTE)].map((m) => normalize(m[0])));
const missing = [...used].filter(([route]) => !documented.has(route));

if (missing.length > 0) {
  console.error('coverage-check: routes used in code but missing from docs/isnap-coverage.md:');
  for (const [route, file] of missing) console.error(`  ${route}  (${file})`);
  process.exit(1);
}
console.log(`coverage-check: ${used.size} iSnap routes, all documented.`);
