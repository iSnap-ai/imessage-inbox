/**
 * Generates the kit's contract files from the reference code:
 * - kit/schemas/view.schema.json from lib/view.ts (strict: required fields,
 *   no extra fields; `?:` fields optional);
 * - kit/contract/routes.json from scripts/kit/routes.ts, after checking that
 *   list against every exported method of app/api/**\/route.ts.
 *
 * Usage: tsx scripts/kit-contract.ts          write both files
 *        tsx scripts/kit-contract.ts --check  fail when either file is not what the code gives
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createGenerator } from 'ts-json-schema-generator';
import { OPERATIONS, PARAMS, type Body } from './kit/routes';

const CHECK = process.argv.includes('--check');
const VIEW_SCHEMA = 'kit/schemas/view.schema.json';
const ROUTES = 'kit/contract/routes.json';
const SCHEMA_REF = '../schemas/view.schema.json#/definitions/';

type Json = Record<string, unknown>;

/** Request bodies: a server reads the fields it knows and ignores any other (PORTING.md). */
const REQUESTS = new Set([
  'LinePatchRequest', 'ChatListRequest', 'ReadRequest', 'ContactCardRequest', 'CardInput', 'SendRequest', 'ReactionRequest',
  'LookupRequest', 'SearchRequest', 'WebhookActionRequest', 'LoginRequest', 'DemoRequest',
]);
/** Discriminated unions: definition → the property that tells the members apart. */
const DISCRIMINATED: Record<string, string> = { LivePatch: 'type', Effect: 'type', LineHealthView: 'kind' };
/** Types in lib/view.ts that are not wire shapes. */
const SKIP = new Set(['Feature']);

function viewSchema(): Json {
  const generator = createGenerator({
    path: 'lib/view.ts',
    tsconfig: 'tsconfig.json',
    expose: 'export',
    topRef: true,
    jsDoc: 'extended',
    additionalProperties: false,
    sortProps: false,
    skipTypeCheck: true,
  });
  // Every exported type of lib/view.ts, each with the definitions it uses.
  const names = [...readFileSync('lib/view.ts', 'utf8').matchAll(/^export (?:interface|type) (\w+)(?!\w|<)/gm)].map((m) => m[1]!).filter((n) => !SKIP.has(n));
  const definitions: Record<string, Json> = {};
  for (const name of names) Object.assign(definitions, (generator.createSchema(name) as Json).definitions as Record<string, Json>);
  for (const name of Object.keys(definitions)) if (SKIP.has(name)) delete definitions[name];
  const generic = Object.keys(definitions).filter((n) => /[^\w]/.test(n));
  if (generic.length) throw new Error(`name these generic types in lib/view.ts: ${generic.join(', ')}`);
  for (const [name, def] of Object.entries(definitions)) {
    if (REQUESTS.has(name)) setOpen(def);
    const key = DISCRIMINATED[name];
    if (key) {
      if (!Array.isArray(def.anyOf)) throw new Error(`${name}: expected a union`);
      def.oneOf = def.anyOf;
      delete def.anyOf;
      def.discriminator = { propertyName: key };
    }
  }
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: 'view.schema.json',
    title: 'iSnap iMessage inbox: the views and bodies of the app server API',
    description:
      'Generated from lib/view.ts in the reference repository (npm run kit:contract). Response shapes are strict: every field listed in required is always present, a field whose type includes null is null when empty, and no other field is sent. A field that is not in required (a `?:` field) is left out when absent. Request shapes are open: a server ignores fields it does not know. Every *_at field is UTC with milliseconds (PORTING.md).',
    definitions: Object.fromEntries(Object.entries(definitions).sort(([a], [b]) => a.localeCompare(b))),
  };
}

/** Marks an object schema (and its nested object literals) as accepting extra fields. */
function setOpen(def: Json): void {
  if (def.type === 'object' && def.additionalProperties === false) def.additionalProperties = true;
  for (const value of Object.values((def.properties as Record<string, Json> | undefined) ?? {})) if (value && typeof value === 'object' && !('$ref' in value)) setOpen(value);
}

// ── routes ──────────────────────────────────────────────────────────────────

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (name === 'route.ts') yield p;
  }
}

/** Every (method, path) the route files export, with Next segments written as {param}. */
function codeRoutes(): Set<string> {
  const out = new Set<string>();
  for (const file of walk('app/api')) {
    const path = '/' + dirname(relative('app', file)).split('/').map((seg) => seg.replace(/^\[\.\.\.(\w+)\]$/, '{$1+}').replace(/^\[(\w+)\]$/, '{$1}')).join('/');
    const source = readFileSync(file, 'utf8');
    const methods = METHODS.filter((m) => new RegExp(`export (const|async function|function) ${m}\\b`).test(source));
    if (methods.length === METHODS.length) out.add(`* ${path}`);
    else for (const m of methods) out.add(`${m} ${path}`);
  }
  return out;
}

function body(b: Body): Json {
  if ('schema' in b) return { $ref: SCHEMA_REF + b.schema };
  if ('array' in b) return { type: 'array', items: { $ref: SCHEMA_REF + b.array } };
  if ('empty' in b) return { empty: true };
  if ('binary' in b) return { binary: true, headers: b.binary.headers };
  return { event_stream: { item: { $ref: SCHEMA_REF + b.event_stream } } };
}

function refsIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => refsIn(v, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === '$ref' && typeof v === 'string') out.push(v);
      else refsIn(v, out);
    }
  }
  return out;
}

function routes(schema: Json): Json {
  const listed = new Set(OPERATIONS.map((o) => `${o.method} ${o.path}`));
  const code = codeRoutes();
  const missing = [...code].filter((r) => !listed.has(r));
  const extra = [...listed].filter((r) => !code.has(r));
  if (missing.length || extra.length) throw new Error(`scripts/kit/routes.ts is out of step with app/api: missing ${missing.join(', ') || '-'}; not in the code ${extra.join(', ') || '-'}`);
  const ids = new Set<string>();
  const operations = OPERATIONS.map((o) => {
    if (ids.has(o.id)) throw new Error(`duplicate operation id ${o.id}`);
    ids.add(o.id);
    const params = [...o.path.matchAll(/\{(\w+)\+?\}/g)].map((m) => m[1]!);
    const request = !o.request
      ? null
      : 'json' in o.request
        ? { json: { $ref: SCHEMA_REF + o.request.json }, optional: Boolean(o.request.optional), ...(o.request.note ? { note: o.request.note } : {}) }
        : 'multipart' in o.request
          ? { multipart: o.request.multipart }
          : { raw: o.request.raw };
    return {
      id: o.id,
      method: o.method,
      path: o.path,
      summary: o.summary,
      auth: o.auth,
      csrf: o.csrf,
      open: Boolean(o.open),
      ...(params.length ? { params: Object.fromEntries(params.map((p) => [p, (PARAMS as Record<string, { schema: object }>)[p]?.schema ?? { type: 'string' }])) } : {}),
      ...(o.query ? { query: o.query } : {}),
      request,
      responses: Object.fromEntries(Object.entries(o.responses).map(([status, b]) => [status, body(b)])),
      errors: o.errors,
      isnap_errors: Boolean(o.isnap),
      ...(o.feature ? { feature: o.feature } : {}),
      ...(o.notes ? { notes: o.notes } : {}),
    };
  });
  const out: Json = {
    $comment: 'Generated from scripts/kit/routes.ts in the reference repository (npm run kit:contract). PORTING.md gives the rules this file cannot express.',
    title: 'iSnap iMessage inbox: the app server API',
    schemas: '../schemas/view.schema.json',
    conventions: {
      json: 'Every JSON response has Content-Type application/json (a charset parameter is allowed) and Cache-Control: no-store, except GET /api/app-health (no Cache-Control required).',
      errors: { $ref: SCHEMA_REF + 'ApiErrorBody' },
      auth: 'auth: needs the inbox_session cookie when APP_PASSWORD is set (401 not_signed_in on /api). csrf: a mutating request from another origin gets 403 bad_origin. open: skips the 503 and session checks (the webhook receiver the CSRF check too).',
      isnap_errors: 'isnap_errors: iSnap refusals pass through with their status and code (an open set); a connection failure is 504 with body status 0.',
      common_errors: ['app_error', 'not_signed_in', 'bad_origin', 'app_password_required'],
    },
    operations,
  };
  const defs = schema.definitions as Json;
  for (const ref of refsIn(out)) {
    const name = ref.slice(SCHEMA_REF.length);
    if (!ref.startsWith(SCHEMA_REF) || !(name in defs)) throw new Error(`unknown schema ${ref}`);
  }
  return out;
}

// ── write or check ──────────────────────────────────────────────────────────

const schema = viewSchema();
const files: [string, string][] = [
  [VIEW_SCHEMA, JSON.stringify(schema, null, 2) + '\n'],
  [ROUTES, JSON.stringify(routes(schema), null, 2) + '\n'],
];
let drift = false;
for (const [path, text] of files) {
  if (CHECK) {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== text) {
      console.error(`kit:check: ${path} is not what the code gives. Run npm run kit:contract and commit it.`);
      drift = true;
    }
  } else {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}
if (drift) process.exit(1);
console.log(CHECK ? `kit:check: contract in step (${OPERATIONS.length} operations, ${Object.keys(schema.definitions as Json).length} schemas).` : `kit:contract: wrote ${files.map(([p]) => p).join(', ')}.`);
