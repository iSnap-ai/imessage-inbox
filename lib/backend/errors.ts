/**
 * The error every backend throws, whatever the source. IsnapBackend maps the
 * SDK's APIError and APIConnectionError to it (lib/backend/isnap/errors.ts);
 * DemoBackend throws it directly. It never carries iSnap's human `message`:
 * code paths branch on `code` and the UI shows its own sentence (§4.12).
 */
export class BackendError extends Error {
  readonly status: number;
  readonly code: string;
  readonly kind: 'api' | 'connection';
  readonly traceId: string | null;
  readonly requestId: string | null;
  readonly retryAfter: number | null;
  readonly issues: { path: string; code: string }[];

  constructor(init: {
    status: number;
    code: string;
    kind?: 'api' | 'connection';
    traceId?: string | null;
    requestId?: string | null;
    retryAfter?: number | null;
    issues?: { path: string; code: string }[];
  }) {
    super(init.code);
    this.name = 'BackendError';
    this.status = init.status;
    this.code = init.code;
    this.kind = init.kind ?? 'api';
    this.traceId = init.traceId ?? null;
    this.requestId = init.requestId ?? null;
    this.retryAfter = init.retryAfter ?? null;
    this.issues = init.issues ?? [];
  }
}

/** The outcome of a send is unknown: no answer, a timeout or an abort (§4.8). */
export function connectionError(code = 'connection_error'): BackendError {
  return new BackendError({ status: 0, code, kind: 'connection' });
}

/**
 * Duck-typed on purpose: Next.js loads instrumentation and route handlers in
 * separate module graphs, so `instanceof` fails across them.
 */
export function isBackendError(err: unknown): err is BackendError {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'BackendError' &&
    typeof (err as { code?: unknown }).code === 'string' &&
    typeof (err as { status?: unknown }).status === 'number'
  );
}

/** The code of any thrown value, for a log line. */
export function errCode(e: unknown): string {
  return typeof e === 'object' && e !== null && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : 'error';
}
