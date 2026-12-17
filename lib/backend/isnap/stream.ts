import 'server-only';
import type { EventSourceStatus } from '@/lib/backend/types';
import { SseParser } from './sse';
import { log } from '@/lib/log';

/**
 * The iSnap event stream consumer (spec §4.6), one per process:
 * GET /v1/webhooks/events/stream?event=*
 *
 * Not through the SDK: `client.request()` buffers the whole body and nothing
 * bounds that read, so on a stream it never returns; it also sends
 * `Accept: application/json`.
 *
 * | Frame or answer                     | Action                                      |
 * | event (data = the event JSON)       | sink, in order                              |
 * | heartbeat (on open, every 15 s)     | liveness; no frame for 45 s → reconnect     |
 * | reconnect_required {retry_after_ms} | wait that long, then reopen                 |
 * | key_revoked                         | stop for good: auth_error                   |
 * | HTTP 401                            | auth_error; stop                            |
 * | 429 rate_limit_exceeded             | wait error.retry_after (60 s); pause jobs   |
 * | 429 event_stream_limit_exceeded     | stream_limit; back off 1 s doubling to 30 s |
 * | 5xx or a dropped connection         | back off 1 s doubling to 30 s               |
 *
 * After every (re)open the caller runs reconcile: the stream is live only,
 * sends nothing from before it opened and ignores Last-Event-ID.
 */
export interface StreamOptions {
  baseUrl: string;
  apiKey: string;
  lineId?: string;
  fetch: typeof fetch;
  sink: (raw: string) => Promise<void>;
  onStatus: (s: EventSourceStatus) => void;
  heartbeatTimeoutMs?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const FIRST_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

export class StreamConsumer {
  private readonly stop$ = new AbortController();
  private delay = FIRST_DELAY_MS;
  /** Number of connection attempts, for tests. */
  attempts = 0;

  constructor(private readonly o: StreamOptions) {}

  stop(): void {
    this.stop$.abort();
  }

  get stopped(): boolean {
    return this.stop$.signal.aborted;
  }

  private sleep(ms: number): Promise<void> {
    return (this.o.sleep ?? defaultSleep)(ms, this.stop$.signal);
  }

  private async backoff(): Promise<void> {
    const wait = this.delay;
    this.delay = Math.min(this.delay * 2, MAX_DELAY_MS);
    await this.sleep(wait);
  }

  async run(): Promise<void> {
    const url = new URL('/v1/webhooks/events/stream', this.o.baseUrl);
    url.searchParams.set('event', '*');
    if (this.o.lineId) url.searchParams.set('line_id', this.o.lineId);

    while (!this.stopped) {
      this.attempts += 1;
      const conn = new AbortController();
      const onStop = () => conn.abort();
      this.stop$.signal.addEventListener('abort', onStop, { once: true });
      try {
        let res: Response;
        try {
          res = await this.o.fetch(url, {
            headers: { authorization: `Bearer ${this.o.apiKey}`, accept: 'text/event-stream' },
            signal: conn.signal,
          });
        } catch {
          if (this.stopped) return;
          this.o.onStatus({ state: 'reconnecting' });
          await this.backoff();
          continue;
        }

        if (res.status === 401) {
          this.o.onStatus({ state: 'auth_error' });
          this.stop();
          return;
        }
        if (res.status === 429) {
          const body = (await res.json().catch(() => null)) as { error?: { code?: string; retry_after?: number } } | null;
          const retryAfter = typeof body?.error?.retry_after === 'number' ? body.error.retry_after : null;
          if (body?.error?.code === 'rate_limit_exceeded') {
            // Each refused request counts against the limit: wait the full time.
            const wait = retryAfter ?? 60;
            this.o.onStatus({ state: 'rate_limited', retryAfterS: wait });
            await this.sleep(wait * 1000);
          } else {
            // event_stream_limit_exceeded: 5 streams per account.
            this.o.onStatus({ state: 'stream_limit', retryAfterS: retryAfter });
            if (retryAfter !== null) await this.sleep(retryAfter * 1000);
            else await this.backoff();
          }
          continue;
        }
        if (!res.ok || !res.body) {
          this.o.onStatus({ state: 'reconnecting' });
          await this.backoff();
          continue;
        }

        this.delay = FIRST_DELAY_MS; // a successful open resets the back-off
        this.o.onStatus({ state: 'opened' });
        this.o.onStatus({ state: 'live' });
        const next = await this.read(res.body, conn);
        if (this.stopped) return;
        if (next.kind === 'revoked') {
          this.o.onStatus({ state: 'auth_error' });
          this.stop();
          return;
        }
        this.o.onStatus({ state: 'reconnecting' });
        if (next.kind === 'reconnect_required') await this.sleep(next.waitMs);
        else await this.backoff();
      } finally {
        this.stop$.signal.removeEventListener('abort', onStop);
        conn.abort();
      }
    }
  }

  private async read(
    body: ReadableStream<Uint8Array>,
    conn: AbortController,
  ): Promise<{ kind: 'dropped' } | { kind: 'revoked' } | { kind: 'reconnect_required'; waitMs: number }> {
    const parser = new SseParser();
    const decoder = new TextDecoder();
    const reader = body.getReader();
    let lastFrame = Date.now();
    const timeout = this.o.heartbeatTimeoutMs ?? 45_000;
    const watchdog = setInterval(() => {
      if (Date.now() - lastFrame > timeout) {
        log.warn('event stream silent, reconnecting', { state: 'heartbeat_timeout' });
        conn.abort();
      }
    }, Math.min(timeout, 5_000));
    try {
      for (;;) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch {
          return { kind: 'dropped' };
        }
        if (chunk.done) return { kind: 'dropped' };
        for (const frame of parser.push(decoder.decode(chunk.value, { stream: true }))) {
          lastFrame = Date.now();
          if (frame.event === 'heartbeat') continue;
          if (frame.event === 'reconnect_required') {
            const ms = Number((JSON.parse(frame.data) as { retry_after_ms?: number }).retry_after_ms ?? 0);
            return { kind: 'reconnect_required', waitMs: Number.isFinite(ms) ? ms : 0 };
          }
          if (frame.event === 'key_revoked') return { kind: 'revoked' };
          await this.o.sink(frame.data);
        }
      }
    } finally {
      clearInterval(watchdog);
      reader.cancel().catch(() => undefined);
    }
  }
}
