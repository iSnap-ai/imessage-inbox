import 'server-only';
import { ISnapClient } from '@isnap/sdk';
import { Limiter, type Budget } from './limiter';
import { waitSeconds } from '@/lib/wait';

/**
 * The two SDK clients, built once per process.
 *
 * - interactive: for calls a person waits on. `maxRetryDelayMs` 5 000 makes a
 *   429 with a 60 s `retry_after` throw at once with `retryAfter` set, so the
 *   UI shows the wait instead of hanging. `timeoutMs` 10 000 bounds each
 *   attempt until the headers arrive, and every call also gets an overall
 *   deadline through `signal`, because body reads are not bounded at all.
 * - background: reconcile, the feed and refresh jobs, with the default
 *   `maxRetryDelayMs` (60 s).
 *
 * Both retry 500 and 503 at most twice (`maxRetries: 2`).
 */
export interface RateHeaders {
  limit: number | null;
  remaining: number | null;
  reset: number | null;
  /** X-iSnap-Quota-Remaining from the last POST /v1/messages. */
  quotaRemaining: number | null;
}

export interface ClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Overall deadline of an interactive call (20 s). */
  deadlineMs?: number;
  timeoutMs?: number;
  onRateLimited?: (retryAfterS: number) => void;
}

export interface Clients {
  interactive: ISnapClient;
  background: ISnapClient;
  limiter: Limiter;
  headers: RateHeaders;
  /** A fresh AbortSignal with the interactive overall deadline. */
  deadline(): AbortSignal;
  /** The fetch used for upload and download URLs: no API key, no limiter. */
  rawFetch: typeof fetch;
}

function budgetOf(method: string, url: URL): Budget {
  if (url.pathname === '/v1/messages') return method === 'POST' ? 'send' : 'messages_read';
  return 'general';
}

export function createClients(opts: ClientOptions): Clients {
  const baseFetch = opts.fetch ?? globalThis.fetch;
  const limiter = new Limiter();
  const headers: RateHeaders = { limit: null, remaining: null, reset: null, quotaRemaining: null };
  const num = (v: string | null) => (v === null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

  /**
   * headerTap: the SDK returns only `data`, never headers (docs: SDK
   * configuration "Read response headers with fetch"). This wrapper reads the
   * rate-limit headers, spends the rate budget before each request, and
   * reports a 429 rate_limit_exceeded. It never logs: Authorization holds the key.
   */
  const headerTap: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    await limiter.take(budgetOf(method, url), init?.signal ?? undefined);
    const res = await baseFetch(input, init);
    headers.limit = num(res.headers.get('X-RateLimit-Limit')) ?? headers.limit;
    headers.remaining = num(res.headers.get('X-RateLimit-Remaining')) ?? headers.remaining;
    headers.reset = num(res.headers.get('X-RateLimit-Reset')) ?? headers.reset;
    // X-iSnap-Quota-Resets-At is the next midnight UTC, not when room frees: not read.
    if (method === 'POST' && url.pathname === '/v1/messages') headers.quotaRemaining = num(res.headers.get('X-iSnap-Quota-Remaining'));
    if (res.status === 429 && opts.onRateLimited) {
      const body = (await res.clone().json().catch(() => null)) as { error?: { code?: string; retry_after?: unknown } } | null;
      if (body?.error?.code === 'rate_limit_exceeded') opts.onRateLimited(waitSeconds(body.error.retry_after) ?? 60);
    }
    return res;
  };

  const common = { apiKey: opts.apiKey, baseUrl: opts.baseUrl, maxRetries: 2, fetch: headerTap };
  const deadlineMs = opts.deadlineMs ?? 20_000;
  return {
    interactive: new ISnapClient({ ...common, maxRetryDelayMs: 5_000, timeoutMs: opts.timeoutMs ?? 10_000 }),
    background: new ISnapClient(common),
    limiter,
    headers,
    deadline: () => AbortSignal.timeout(deadlineMs),
    rawFetch: baseFetch,
  };
}
