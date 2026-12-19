import 'server-only';
import type { EventSourceStatus } from '@/lib/backend/types';
import { SseParser } from './sse';
import { log } from '@/lib/log';
import { timerMs, waitSeconds } from '@/lib/wait';

/**
 * The iSnap event stream consumer (P-56), one per process:
 * GET /v1/webhooks/events/stream?event=*
 *
 * Not through the SDK: `client.request()` buffers the whole body and nothing
 * bounds that read, so on a stream it never returns; it also sends
 * `Accept: application/json`.
 *
 * | Frame or answer                     | Action                                      |
 * | event (data = the event JSON)       | sink, in order                              |
 * | heartbeat (on open, every 15 s)     | liveness; no frame for 45 s → reconnect     |
 * | no answer to the opening for 45 s   | back off, as for a dropped connection       |
 * | reconnect_required {retry_after_ms} | wait that long, then reopen (a value that   |
 * |                                     | is missing or makes no sense, or data that  |
 * |                                     | is not JSON: back off, as for a drop)       |
 * | key_revoked                         | stop for good: auth_error                   |
 * | HTTP 401                            | auth_error; stop                            |
 * | 429 rate_limit_exceeded             | stream_limit; wait error.retry_after (60 s); |
 * |                                     | pause the jobs                              |
 * | 429 event_stream_limit_exceeded     | stream_limit; back off 1 s doubling to 30 s |
 * | 5xx or a dropped connection         | back off 1 s doubling to 30 s               |
 *
 * A wait iSnap gives counts only as a finite number above zero, at most an
 * hour (lib/wait.ts); anything else is none.
 *
 * While the jobs are paused after a 429 rate_limit_exceeded on any call
 * (`pausedUntil`), the stream does not open again; an open stream stays open.
 * A path prefix of the base URL is kept, as the client keeps it. The time the
 * sink takes for an event is not silence: a read in it can wait out a 429.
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
  /** Unix ms until which the jobs are paused after a 429 rate_limit_exceeded (0: not paused). */
  pausedUntil?: () => number;
  now?: () => number;
}

/** The stream URL under the base URL, keeping a path prefix (`https://host/prefix` → `/prefix/v1/…`). */
export function streamUrl(baseUrl: string, lineId?: string): URL {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/v1/webhooks/events/stream`;
  url.search = '';
  url.searchParams.set('event', '*');
  if (lineId) url.searchParams.set('line_id', lineId);
  return url;
}

const FIRST_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

/** The longest silence, of an open stream and of one that is being opened. */
const SILENCE_MS = 45_000;

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, timerMs(ms));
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
    const url = streamUrl(this.o.baseUrl, this.o.lineId);
    const now = this.o.now ?? Date.now;

    while (!this.stopped) {
      // Opening counts against the rate limit: wait out a pause first.
      const paused = (this.o.pausedUntil?.() ?? 0) - now();
      if (paused > 0) {
        await this.sleep(paused);
        continue;
      }
      this.attempts += 1;
      const conn = new AbortController();
      const onStop = () => conn.abort();
      this.stop$.signal.addEventListener('abort', onStop, { once: true });
      // Runs until the answer is there: the headers of a stream, the whole of a refusal.
      const opening = setTimeout(() => {
        log.warn('event stream got no answer, reconnecting', { state: 'open_timeout' });
        conn.abort();
      }, this.o.heartbeatTimeoutMs ?? SILENCE_MS);
      try {
        let res: Response;
        try {
          res = await this.o.fetch(url, {
            headers: { authorization: `Bearer ${this.o.apiKey}`, accept: 'text/event-stream' },
            signal: conn.signal,
          });
        } catch {
          clearTimeout(opening);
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
          const body = (await res.json().catch(() => null)) as { error?: { code?: string; retry_after?: unknown } } | null;
          clearTimeout(opening);
          const retryAfter = waitSeconds(body?.error?.retry_after);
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
        clearTimeout(opening);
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
        clearTimeout(opening);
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
    let working = false; // the sink has an event: what the stream sends meanwhile waits
    const timeout = this.o.heartbeatTimeoutMs ?? SILENCE_MS;
    const watchdog = setInterval(() => {
      if (!working && Date.now() - lastFrame > timeout) {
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
            let data: unknown;
            try {
              data = JSON.parse(frame.data);
            } catch {
              return { kind: 'dropped' }; // not JSON: back off, as for a drop
            }
            const ms = (data as { retry_after_ms?: unknown } | null)?.retry_after_ms;
            const wait = waitSeconds(typeof ms === 'number' ? ms / 1000 : ms);
            // Missing, or a value that makes no sense: back off, as for a drop, never a reopen at once.
            return wait === null ? { kind: 'dropped' } : { kind: 'reconnect_required', waitMs: wait * 1000 };
          }
          if (frame.event === 'key_revoked') return { kind: 'revoked' };
          working = true;
          try {
            await this.o.sink(frame.data);
          } finally {
            working = false;
            lastFrame = Date.now();
          }
        }
      }
    } finally {
      clearInterval(watchdog);
      reader.cancel().catch(() => undefined);
    }
  }
}
