import 'server-only';
import { isBackendError } from '@/lib/backend/errors';
import { log } from '@/lib/log';
import type { ApiErrorBody } from '@/lib/view';

/**
 * Route handler helpers. Errors to the browser carry the code, the status,
 * trace and request ids and retry_after, never iSnap's `message` (spec §8).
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

export async function readJson<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new AppError(400, 'invalid_json');
  }
}

export type Ctx<P extends Record<string, string>> = { params: Promise<P> };
