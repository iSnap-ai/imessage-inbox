import 'server-only';
import { APIConnectionError, APIError } from '@isnap/sdk';
import { BackendError } from '@/lib/backend/errors';

/**
 * Maps SDK errors to BackendError (docs: SDK "Errors"). Keeps `code`, the
 * status, `traceId`, `requestId`, `retryAfter` and the issue paths; drops
 * iSnap's human `message`, which the UI never shows or branches on.
 *
 * An APIConnectionError, a timeout, or an abort by the overall deadline all
 * mean the outcome is unknown: kind 'connection' (§4.8).
 */
export function toBackendError(err: unknown): BackendError {
  if (err instanceof BackendError) return err;
  if (err instanceof APIError) {
    // `issues[].path` is an array at run time although the type says string.
    const issues = Array.isArray(err.issues)
      ? err.issues.map((i) => ({ path: Array.isArray(i.path) ? (i.path as unknown[]).join('.') : String(i.path ?? ''), code: String(i.code ?? '') }))
      : [];
    return new BackendError({
      status: err.status,
      code: err.code || `http_${err.status}`,
      traceId: err.traceId || null,
      requestId: err.requestId || null,
      retryAfter: typeof err.retryAfter === 'number' ? err.retryAfter : null,
      issues,
    });
  }
  if (err instanceof APIConnectionError) return new BackendError({ status: 0, code: 'connection_error', kind: 'connection' });
  if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return new BackendError({ status: 0, code: 'timeout', kind: 'connection' });
  }
  return new BackendError({ status: 0, code: 'connection_error', kind: 'connection' });
}

/** Runs an SDK call and rethrows its error as a BackendError. */
export async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toBackendError(err);
  }
}

export function isNotFound(err: unknown): boolean {
  return err instanceof APIError ? err.status === 404 : err instanceof BackendError && err.status === 404;
}
