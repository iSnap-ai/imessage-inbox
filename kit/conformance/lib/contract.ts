import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { Ajv, type ValidateFunction } from 'ajv';

/**
 * The written contract (kit/contract/routes.json and kit/schemas/view.schema.json)
 * as checks: ajv with the discriminator keyword, the timestamp form of
 * every `*_at` value (P-62), and the `?:` fields that are never null (P-7).
 */
const kit = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'));

export interface Operation {
  id: string;
  method: string;
  path: string;
  auth: boolean;
  csrf: boolean;
  open: boolean;
  responses: Record<string, Record<string, unknown>>;
  errors: string[];
  isnap_errors: boolean;
}

export const routes = kit('contract/routes.json') as { operations: Operation[]; conventions: { common_errors: string[] } };
export const operation = (id: string): Operation => {
  const op = routes.operations.find((o) => o.id === id);
  if (!op) throw new Error(`no operation ${id} in routes.json`);
  return op;
};

const ajv = new Ajv({ allErrors: true, strict: false, discriminator: true });
ajv.addSchema(kit('schemas/view.schema.json'), 'view.schema.json');
const local = (ref: string) => ({ $ref: ref.replace('../schemas/view.schema.json', 'view.schema.json') });
const cache = new Map<string, ValidateFunction>();

/** A validator for a response entry of routes.json (a $ref, or an array of a $ref). */
export function validator(body: Record<string, unknown>): ValidateFunction {
  const key = JSON.stringify(body);
  let v = cache.get(key);
  if (!v) {
    const items = body.items as Record<string, unknown> | undefined;
    v = ajv.compile(body.type === 'array' ? { type: 'array', items: local(String(items?.$ref)) } : local(String(body.$ref)));
    cache.set(key, v);
  }
  return v;
}

export const definition = (name: string) => validator({ $ref: `../schemas/view.schema.json#/definitions/${name}` });
export const errorsText = (v: ValidateFunction) => ajv.errorsText(v.errors, { separator: '; ' });

export const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Every value of a key ending in `_at` that is not null and not in the stored timestamp form (P-62). */
export function badTimestamps(value: unknown, path = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => badTimestamps(v, `${path}[${i}]`));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const here = `${path}.${k}`;
    const own = k.endsWith('_at') && v !== null && !(typeof v === 'string' && TIMESTAMP.test(v)) ? [`${here}=${JSON.stringify(v)}`] : [];
    return [...own, ...badTimestamps(v, here)];
  });
}

/** The `?:` fields typed without null (P-7), by the property that holds their object. */
const NEVER_NULL: Record<string, string[]> = {
  queue_info: ['messages_ahead_in_queue', 'daily_slot_of', 'target_activity_hour', 'next_slot_available_at', 'reply_lane', 'daily_replies_used', 'daily_reply_limit'],
  reason_detail: ['used', 'limit', 'replied', 'of', 'recipients'],
};

/** Every optional field sent as null where P-7 says it is left out instead. */
export function nullOptionals(value: unknown, path = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => nullOptionals(v, `${path}[${i}]`));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const here = `${path}.${k}`;
    const own = NEVER_NULL[k] && v && typeof v === 'object' ? NEVER_NULL[k].filter((f) => f in v && (v as Record<string, unknown>)[f] === null).map((f) => `${here}.${f}`) : [];
    return [...own, ...nullOptionals(v, here)];
  });
}

/** Every problem of one JSON answer of an operation: its status, its schema, its timestamps, its nulls. */
export function problems(op: Operation, status: number, body: unknown): string[] {
  const out: string[] = [];
  const entry = op.responses[String(status)];
  if (status >= 400 && !entry) {
    const v = definition('ApiErrorBody');
    if (!v(body)) out.push(`error envelope: ${errorsText(v)}`);
    else if ((body as { error: { status: number } }).error.status !== status && status !== 504) out.push(`error.status ${(body as { error: { status: number } }).error.status} with HTTP ${status}`);
    return out;
  }
  if (!entry) return [`status ${status} is not in routes.json for ${op.id}`];
  const v = validator(entry);
  if (!v(body)) out.push(`schema: ${errorsText(v)}`);
  out.push(...badTimestamps(body).map((t) => `timestamp ${t}`));
  out.push(...nullOptionals(body).map((t) => `null optional field ${t}`));
  return out;
}

export interface RawAnswer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/**
 * A request over plain HTTP, with any Host header (fetch cannot set one).
 * With `chunked` the body goes out in pieces and its length is not stated.
 */
export function raw(baseURL: string, method: string, path: string, headers: Record<string, string>, body?: Buffer | string, o: { chunked?: boolean } = {}): Promise<RawAnswer> {
  const url = new URL(baseURL);
  const length: Record<string, string> = body === undefined ? {} : o.chunked ? { 'transfer-encoding': 'chunked' } : { 'content-length': String(Buffer.byteLength(body)) };
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: url.hostname, port: url.port, method, path, headers: { ...headers, ...length } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (o.chunked && body !== undefined) {
      const bytes = Buffer.from(body);
      for (let at = 0; at < bytes.length; at += 65_536) req.write(bytes.subarray(at, at + 65_536));
      req.end();
    } else req.end(body);
  });
}

/** JSON text of exactly `bytes` bytes: the spaces at its end change nothing. */
export const padded = (json: string, bytes: number): string => json + ' '.repeat(bytes - Buffer.byteLength(json));

/** A multipart/form-data body with file parts. */
export function multipart(parts: { name: string; filename: string; content_type: string; bytes: Buffer }[]): { body: Buffer; type: string } {
  const boundary = '----conformance0123456789';
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: ${p.content_type}\r\n\r\n`), p.bytes, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), type: `multipart/form-data; boundary=${boundary}` };
}
