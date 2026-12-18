// The iSnap operations this inbox calls, for the kit:
// - kit/isnap/operations.json: each operation with the client, key, retry
//   and budget rules the reference applies (lib/backend/isnap/**, scripts/webhook-*.ts);
// - kit/isnap/openapi.subset.json: the public OpenAPI trimmed to those
//   operations and the components they use.
//
// Run by hand with a freshly downloaded spec (no key needed):
//   curl -fsSL https://api.isnap.ai/openapi.json -o /tmp/openapi.json
//   node scripts/kit-isnap-subset.mjs /tmp/openapi.json
// `node scripts/kit-isnap-subset.mjs --check` (in npm run kit:check) checks,
// with no network, that operations.json matches docs/isnap-coverage.md, that
// the subset holds every operation, and that the untyped arrays are typed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const DOC = 'docs/isnap-coverage.md';
const OPS = 'kit/isnap/operations.json';
const SUBSET = 'kit/isnap/openapi.subset.json';

// client: interactive (a person waits: 10 s per attempt, 20 s overall, retry waits up to 5 s) or background (jobs: retry waits up to 60 s).
// key: given (the caller's Idempotency-Key, the same on every retry), auto (the client makes one per call), none.
// retries: the most retries (on connection errors, 500, 503, a non-JSON 5xx, and a 429 that is not a quota error).
// budget: send and messages_read share 60 a minute (20 kept for sends); every call counts in general (100 a minute); none: not counted.
const RULES = {
  'GET /v1/lines/my': { client: 'background', key: 'none', retries: 2, budget: 'general', note: 'The key check uses it too (interactive); never send a message to check a key.' },
  'GET /v1/lines/{id}': { client: 'interactive', key: 'none', retries: 2, budget: 'general', note: '404 for shared, test and pool lines: read as null.' },
  'PATCH /v1/lines/{id}': { client: 'interactive', key: 'auto', retries: 2, budget: 'general', note: 'Only { metadata } (the line label).' },
  'GET /v1/lines/{id}/health': { client: 'interactive', key: 'none', retries: 2, budget: 'general', note: '403 rental_health_not_exposed is the not_exposed shape, not an error; { byod: false, state } is the rental shape.' },
  'GET /v1/lines/{id}/quota': { client: 'interactive', key: 'none', retries: 2, budget: 'general' },
  'GET /v1/lines/{id}/config': { client: 'interactive', key: 'none', retries: 2, budget: 'general', note: 'Read only: PATCH is never called.' },
  'GET /v1/lines/{id}/queue': { client: 'interactive', key: 'none', retries: 2, budget: 'general', note: 'Never asks for delivered_to_device.' },
  'GET /v1/lines/{id}/health-score': { client: 'interactive', key: 'none', retries: 2, budget: 'general' },
  'GET /v1/lines/{id}/health-score/report': { client: 'interactive', key: 'none', retries: 2, budget: 'general' },
  'GET /v1/attention': { client: 'background', key: 'none', retries: 2, budget: 'general' },
  'GET /v1/chats': { client: 'background', key: 'none', retries: 2, budget: 'general', note: 'Paged by hand: next_cursor only when has_more.' },
  'GET /v1/chats/{chat_id}': { client: 'background', key: 'none', retries: 2, budget: 'general', note: '404 is null.' },
  'GET /v1/chats/{chat_id}/participants': { client: 'interactive', key: 'none', retries: 2, budget: 'general' },
  'POST /v1/chats/{chat_id}/read': { client: 'interactive', key: 'auto', retries: 2, budget: 'general', note: 'Sends read receipts; not idempotent: once per open, a repeat within 10 s is dropped.' },
  'POST /v1/chats/{chat_id}/typing': { client: 'interactive', key: 'auto', retries: 2, budget: 'general' },
  'DELETE /v1/chats/{chat_id}/typing': { client: 'interactive', key: 'auto', retries: 2, budget: 'general' },
  'POST /v1/chats/{chat_id}/share-contact-card': { client: 'interactive', key: 'given', retries: 0, budget: 'general', note: 'A repeat after queueing is a 409: never retried.' },
  'GET /v1/messages': { client: 'background', key: 'none', retries: 2, budget: 'messages_read', note: 'Paged by hand with the same filters on every page; no kind filter. The read of an opened or scrolled thread has the interactive limits: a person waits for it (PORTING.md P-35, P-55).' },
  'POST /v1/messages': { client: 'interactive', key: 'given', retries: 2, budget: 'send', note: 'The key is the client draft key; metadata carries only inbox_send_id.' },
  'GET /v1/messages/{id}': { client: 'interactive', key: 'none', retries: 2, budget: 'general', note: '404 is null (normal after 72 h).' },
  'DELETE /v1/messages/{id}': { client: 'interactive', key: 'auto', retries: 2, budget: 'general', note: 'A retried cancel can answer 409 too_late_to_cancel: the caller re-reads.' },
  'POST /v1/messages/{id}/reactions': { client: 'interactive', key: 'given', retries: 2, budget: 'general', note: 'A new key per action: keys are shared with sends on the line.' },
  'DELETE /v1/messages/{id}/reactions': { client: 'interactive', key: 'given', retries: 2, budget: 'general', note: 'A new key per action.' },
  'POST /v1/lookup': { client: 'interactive', key: 'auto', retries: 2, budget: 'general', note: 'A 202 is pending: repeat after retry_after.' },
  'POST /v1/attachments': { client: 'interactive', key: 'given', retries: 2, budget: 'general', note: 'Then one PUT of the bytes to upload_url with required_headers and no API key (not counted, not retried).' },
  'GET /v1/attachments/{id}': { client: 'interactive', key: 'none', retries: 2, budget: 'general', note: 'A fresh download_url per download, streamed with no API key; the URL never reaches the browser.' },
  'GET /v1/health': { client: 'interactive', key: 'none', retries: 0, budget: 'general', note: 'A bare body (no envelope); 200 and 503 are both answers.' },
  'GET /v1/version': { client: 'interactive', key: 'none', retries: 2, budget: 'general' },
  'GET /v1/fleet/health': { client: 'interactive', key: 'none', retries: 2, budget: 'general' },
  'GET /v1/webhooks/events/stream': { client: 'stream', key: 'none', retries: 0, budget: 'none', note: 'Not through the JSON client: Accept text/event-stream, ?event=* (and line_id when one line is configured). Reconnect rules in PORTING.md.' },
  'GET /v1/webhooks/events': { client: 'background', key: 'none', retries: 2, budget: 'general', note: 'The feed, webhook mode only: every page since the last walk minus 10 min.' },
  'GET /v1/webhooks': { client: 'interactive', key: 'none', retries: 2, budget: 'general' },
  'PATCH /v1/webhooks/{id}': { client: 'interactive', key: 'auto', retries: 2, budget: 'general', note: 'Only { active: true } (the optional webhook_admin feature).' },
  'GET /v1/webhooks/{id}/deliveries': { client: 'interactive', key: 'none', retries: 2, budget: 'general', note: 'Never read request_body_snippet: it holds personal data. At most 50.' },
  'POST /v1/webhooks/{id}/deliveries/{delivery_id}/replay': { client: 'interactive', key: 'auto', retries: 0, budget: 'general', note: 'Not deduplicated by the API: never retried (the optional webhook_admin feature).' },
  'POST /v1/webhooks': { client: 'setup', key: 'auto', retries: 0, budget: 'none', note: 'The webhook create command only, run by a person; not deduplicated by the API.' },
  'POST /v1/webhooks/{id}/rotate-secret': { client: 'setup', key: 'auto', retries: 0, budget: 'none', note: 'The webhook rotate command only, run by a person.' },
};
const SETUP = new Set(['POST /v1/webhooks', 'POST /v1/webhooks/{id}/rotate-secret']);

/** Every "METHOD /v1/…" in the coverage table's first column. */
function documented() {
  const out = new Set();
  for (const line of readFileSync(DOC, 'utf8').split('\n')) {
    const cell = line.startsWith('| `') ? line.split('|')[1] : null;
    if (!cell) continue;
    const path = cell.match(/\/v1\/[^`\s]*/)?.[0];
    for (const m of cell.match(/\b(GET|POST|PATCH|PUT|DELETE)\b/g) ?? []) if (path) out.add(`${m} ${path}`);
  }
  return out;
}

function operations() {
  const doc = documented();
  const listed = new Set(Object.keys(RULES).filter((k) => !SETUP.has(k)));
  const missing = [...doc].filter((k) => !listed.has(k));
  const extra = [...listed].filter((k) => !doc.has(k));
  if (missing.length || extra.length) throw new Error(`kit-isnap-subset: RULES out of step with ${DOC}: missing ${missing.join(', ') || '-'}; not documented ${extra.join(', ') || '-'}`);
  return {
    $comment: `Generated by scripts/kit-isnap-subset.mjs from ${DOC} and the reference client. Every operation the inbox calls, and nothing else: operations that cost money or cannot be undone are never called.`,
    rules: {
      client: 'interactive: a person waits (10 s per attempt, 20 s overall, a 429 retry_after over 5 s fails at once). background: jobs (a 429 retry_after up to 60 s is waited). stream: the event stream (PORTING.md). setup: the webhook commands only.',
      key: 'given: the caller passes the Idempotency-Key, the same on every retry. auto: the client makes one per call and keeps it on retries. none: no key.',
      retries: 'At most this many retries, on a connection error, 500, 503, a 5xx that is not JSON, or a 429 that is not a quota error (new_contact_quota_exceeded, known_contact_quota_exceeded, total_message_quota_exceeded, queue_full, pool_exhausted, lookup_rate_limit_exceeded). Waits: retry_after seconds when a 429 gives one, otherwise 250 ms x 2^n plus up to 100 ms of jitter.',
      budget: 'Calls per rolling 60 s: general 100 (every counted call); send and messages_read share 60, and reads wait while fewer than 20 are left. none: not counted.',
    },
    operations: Object.entries(RULES).map(([k, r]) => {
      const [method, path] = k.split(' ');
      return { method, path, ...r };
    }),
  };
}

// Array properties the public spec gives no type (only nullable and a
// description that says what they hold). The subset states the type so that
// a port can check its models against it: arrays of strings, still nullable.
const TYPED_ARRAYS = [
  ['Line', 'capabilities'],
  ['Webhook', 'events'],
  ['Webhook', 'line_ids'],
];
function typeArrays(schemas) {
  for (const [schema, prop] of TYPED_ARRAYS) {
    const p = schemas?.[schema]?.properties?.[prop];
    if (!p) throw new Error(`kit-isnap-subset: ${schema}.${prop} is not in the OpenAPI`);
    if (p.type === undefined) schemas[schema].properties[prop] = { type: 'array', items: { type: 'string' }, ...p };
  }
}

/** The spec with only these operations and the components they reach. */
function subset(spec, ops) {
  const paths = {};
  for (const { method, path } of ops) {
    const item = spec.paths?.[path];
    const op = item?.[method.toLowerCase()];
    if (!op) throw new Error(`kit-isnap-subset: ${method} ${path} is not in the OpenAPI`);
    paths[path] ??= {};
    if (item.parameters) paths[path].parameters = item.parameters;
    paths[path][method.toLowerCase()] = op;
  }
  const keep = { schemas: new Set(), parameters: new Set(), securitySchemes: new Set(Object.keys(spec.components?.securitySchemes ?? {})) };
  const visit = (value) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return;
    for (const [k, v] of Object.entries(value)) {
      if (k === '$ref' && typeof v === 'string') {
        const [, kind, name] = v.match(/^#\/components\/(\w+)\/(.+)$/) ?? [];
        if (kind && keep[kind] && !keep[kind].has(name)) {
          keep[kind].add(name);
          visit(spec.components[kind][name]);
        }
      } else visit(v);
    }
  };
  visit(paths);
  const components = {};
  for (const [kind, names] of Object.entries(keep)) {
    if (!names.size) continue;
    components[kind] = Object.fromEntries([...names].sort().map((n) => [n, structuredClone(spec.components[kind][n])]));
  }
  typeArrays(components.schemas);
  return {
    openapi: spec.openapi,
    info: { ...spec.info, description: `The public iSnap OpenAPI (${spec.info?.version}), trimmed by scripts/kit-isnap-subset.mjs to the operations in operations.json and the components they use. ${TYPED_NOTE}` },
    ...(spec.security ? { security: spec.security } : {}),
    paths,
    components,
  };
}

const TYPED_NOTE = `${TYPED_ARRAYS.map(([s, p]) => `${s}.${p}`).join(', ')} have no type in the public spec; here they are arrays of strings (nullable as there).`;

const arg = process.argv[2];
const ops = operations();
const opsText = JSON.stringify(ops, null, 2) + '\n';
if (arg === '--check') {
  const problems = [];
  if (!existsSync(OPS) || readFileSync(OPS, 'utf8') !== opsText) problems.push(`${OPS} is not what ${DOC} and the rules give: run node scripts/kit-isnap-subset.mjs <openapi.json>.`);
  if (!existsSync(SUBSET)) problems.push(`${SUBSET} is missing.`);
  else {
    const spec = JSON.parse(readFileSync(SUBSET, 'utf8'));
    for (const { method, path } of ops.operations) if (!spec.paths?.[path]?.[method.toLowerCase()]) problems.push(`${SUBSET} lacks ${method} ${path}.`);
    for (const [schema, prop] of TYPED_ARRAYS) {
      const p = spec.components?.schemas?.[schema]?.properties?.[prop];
      if (p?.type !== 'array' || p.items?.type !== 'string') problems.push(`${SUBSET}: ${schema}.${prop} is not typed as an array of strings.`);
    }
  }
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`kit:check: ${ops.operations.length} iSnap operations, all in the OpenAPI subset.`);
} else if (arg) {
  const spec = JSON.parse(readFileSync(arg, 'utf8'));
  mkdirSync('kit/isnap', { recursive: true });
  writeFileSync(OPS, opsText);
  writeFileSync(SUBSET, JSON.stringify(subset(spec, ops.operations), null, 2) + '\n');
  console.log(`kit-isnap-subset: wrote ${OPS} (${ops.operations.length} operations) and ${SUBSET} from API ${spec.info?.version}.`);
} else {
  console.error('usage: node scripts/kit-isnap-subset.mjs <openapi.json> | --check');
  process.exit(2);
}
