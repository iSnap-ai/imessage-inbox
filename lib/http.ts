import 'server-only';
import { isBackendError } from '@/lib/backend/errors';
import { JSON_BODY_MAX, readText } from '@/lib/body';
import { log } from '@/lib/log';
import type { ApiErrorBody } from '@/lib/view';

/**
 * Route handler helpers. Errors to the browser carry the code, the status,
 * trace and request ids and retry_after, never iSnap's `message` (P-10).
 */
export function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly issues: { path: string; code: string }[] = [],
  ) {
    super(code);
    this.name = 'AppError';
  }
}

export function errorBody(err: unknown): { body: ApiErrorBody; status: number } {
  if (isBackendError(err)) {
    const status = err.kind === 'connection' ? 504 : err.status >= 400 ? err.status : 502;
    return {
      status,
      body: {
        error: {
          status: err.status,
          code: err.code,
          kind: err.kind,
          trace_id: err.traceId,
          request_id: err.requestId,
          retry_after: err.retryAfter,
          issues: err.issues,
        },
      },
    };
  }
  if (err instanceof Error && err.name === 'AppError') {
    const e = err as AppError;
    return { status: e.status, body: { error: { status: e.status, code: e.code, kind: 'app', trace_id: null, request_id: null, retry_after: null, issues: e.issues } } };
  }
  return { status: 500, body: { error: { status: 500, code: 'app_error', kind: 'app', trace_id: null, request_id: null, retry_after: null, issues: [] } } };
}

/** 404 not_found in the JSON error shape: an unknown /api path, whatever the method. */
export function notFound(): Response {
  return json(errorBody(new AppError(404, 'not_found')).body, 404);
}

/** Wraps a handler: any thrown error becomes the JSON error shape; only its code is logged. */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (err) {
      const { body, status } = errorBody(err);
      if (status >= 500) log.warn('request failed', { code: body.error.code, status, traceId: body.error.trace_id, requestId: body.error.request_id });
      return json(body, status);
    }
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The text of a JSON body, whatever its Content-Type. One over 4,000,000 bytes is 400 invalid_json on every route. */
async function jsonText(req: Request): Promise<string> {
  const text = await readText(req, JSON_BODY_MAX);
  if (text === null) throw new AppError(400, 'invalid_json');
  return text;
}

/**
 * A JSON body (P-9): a body that is missing or not JSON is 400 invalid_json;
 * JSON that is not an object (an array, a string, a number, true, false or
 * null) is read as `{}`, so the field checks answer.
 */
export async function readJson<T>(req: Request): Promise<T> {
  let data: unknown;
  try {
    data = JSON.parse(await jsonText(req));
  } catch {
    throw new AppError(400, 'invalid_json');
  }
  return (isObject(data) ? data : {}) as T;
}

/** An optional JSON body (P-9): missing, not JSON or not an object is `{}`. */
export async function readOptionalJson<T>(req: Request): Promise<T> {
  const text = await jsonText(req);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = {};
  }
  return (isObject(data) ? data : {}) as T;
}

/** The JSON type a request field must have (P-8). */
export type FieldType = 'string' | 'boolean' | 'string[]' | 'object';

const hasType: Record<FieldType, (v: unknown) => boolean> = {
  string: (v) => typeof v === 'string',
  boolean: (v) => typeof v === 'boolean',
  'string[]': (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  object: isObject,
};

/**
 * P-8: a field of the wrong JSON type is 400 validation_failed with the field
 * as the issue path (code `invalid`, `prefix` before nested fields), never
 * 500. `null` counts as absent. Fields are checked in the order given.
 */
export function checkFields(body: Record<string, unknown>, fields: Record<string, FieldType>, prefix = ''): void {
  for (const [name, type] of Object.entries(fields)) {
    const v = body[name];
    if (v !== undefined && v !== null && !hasType[type](v)) throw new AppError(400, 'validation_failed', [{ path: `${prefix}${name}`, code: 'invalid' }]);
  }
}

export type Ctx<P extends Record<string, string>> = { params: Promise<P> };
