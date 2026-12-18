import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IsnapBackend } from '@/lib/backend/isnap/backend';
import { LineSync, type Runtime } from '@/lib/runtime';
import { startJobs } from '@/lib/sync/jobs';
import type { LiveStatus } from '@/lib/view';
import { fakeIsnap, fail, FAKE_LINE, ok, type Handler } from '../../kit/conformance/fake-isnap/index';
import { testDeps } from '../helpers/runtime';

/**
 * P-31: the connection status says how events reach the inbox, and nothing
 * else. A rate limit on a call pauses the background work (P-55) and leaves
 * the status alone; only a refused opening of the event stream is shown.
 */
const KEY = 'isnap_test_' + '0'.repeat(64);
const STREAM = '/v1/webhooks/events/stream';
const limited = (retry_after?: number, code = 'rate_limit_exceeded') => fail(429, code, retry_after === undefined ? {} : { retry_after });

/** The jobs on a live backend. iSnap answers what the handlers say, else as an account with one line and no messages. */
function boot(events: 'stream' | 'webhook', ...handlers: Handler[]) {
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const { fetch, requests } = fakeIsnap([
    ...handlers,
    (r, init) => {
      if (r.path === '/v1/lines/my') return ok({ lines: [FAKE_LINE] });
      if (r.path === '/v1/attention') return ok({ entries: [] });
      if (r.path === STREAM) {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            streams.push(c);
            init?.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
          },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      }
      return ok({ items: [], has_more: false, next_cursor: null });
    },
  ]);
  const { store, bus, deps } = testDeps();
  const backend = new IsnapBackend({ apiKey: KEY, baseUrl: 'http://127.0.0.1:9', events, feedPollSeconds: 300, lineIds: [] }, { fetch });
  const shown: LiveStatus[] = [bus.currentStatus()];
  bus.subscribe((e) => void (e.type === 'status' && e.status.state !== 'syncing' && shown.push(e.status)));
  const rt = { env: { mode: 'live', events, lineIds: [], retentionDays: 30, chatSyncMax: 500 }, store, bus, deps, backend, pausedUntil: 0, stopJobs: null, publish: () => undefined } as unknown as Runtime;
  rt.lines = new LineSync(() => rt);
  startJobs(rt);
  return { rt, backend, requests, streams, shown, status: () => bus.currentStatus(), opens: () => requests.filter((r) => r.path === STREAM).length };
}
/** The first `times` requests for a path get this answer. */
const first = (path: string, times: number, answer: () => Response): Handler => {
  let left = times;
  return (r) => (r.path === path && left-- > 0 ? answer() : undefined);
};
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

let running: Runtime | null = null;
const start = (...args: Parameters<typeof boot>) => {
  const w = boot(...args);
  running = w.rt;
  return w;
};
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  running?.stopJobs?.();
  vi.useRealTimers();
});

describe('a 429 rate_limit_exceeded on a call', () => {
  it.each([
    ['stream', 'live'],
    ['webhook', 'webhooks'],
  ] as const)('%s mode: pauses the background work and leaves the status %s', async (events, state) => {
    const w = start(events, first(`/v1/lines/${FAKE_LINE.id}/quota`, 1, () => limited(30)));
    await wait(100);
    expect(w.status()).toEqual({ state });
    await expect(w.backend.lineQuota(FAKE_LINE.id)).rejects.toMatchObject({ code: 'rate_limit_exceeded', retryAfter: 30 });
    expect(w.rt.pausedUntil).toBe(Date.now() + 30_000);
    expect(w.status()).toEqual({ state });
    await wait(40_000);
    expect(w.status()).toEqual({ state });
    expect(w.shown.map((s) => s.state)).not.toContain('stream_limit');
  });

  it.each([
    ['stream', 'live'],
    ['webhook', 'webhooks'],
  ] as const)('%s mode: on the first lines refresh, the status stays reconnecting until the source opens', async (events, state) => {
    const w = start(events, first('/v1/lines/my', 3, () => limited(2)));
    await wait(3_900); // the first call and one retry refused
    expect(w.rt.pausedUntil).toBeGreaterThan(Date.now());
    expect(w.status()).toEqual({ state: 'reconnecting' });
    await wait(10_000);
    expect(w.status()).toEqual({ state });
    expect([...new Set(w.shown.map((s) => s.state))]).toEqual(['reconnecting', state]);
  });
});

describe('a 429 on the opening of the event stream', () => {
  it.each([
    ['rate_limit_exceeded', 20, 20],
    ['rate_limit_exceeded', undefined, 60],
    ['event_stream_limit_exceeded', 20, 20],
    ['event_stream_limit_exceeded', undefined, null],
  ] as const)('%s with retry_after %s: stream_limit until the next open', async (code, retryAfter, shown) => {
    const w = start('stream', first(STREAM, 1, () => limited(retryAfter, code)));
    await wait(100);
    expect(w.status()).toEqual({ state: 'stream_limit', retry_after_s: shown });
    await wait((shown ?? 1) * 1000 + 100);
    expect(w.opens()).toBe(2);
    expect(w.status()).toEqual({ state: 'live' });
  });

  it('a call refused meanwhile holds the next open back, and the open still ends stream_limit', async () => {
    const w = start('stream', first(STREAM, 1, () => limited(5, 'event_stream_limit_exceeded')), first(`/v1/lines/${FAKE_LINE.id}/quota`, 1, () => limited(30)));
    await wait(100);
    await expect(w.backend.lineQuota(FAKE_LINE.id)).rejects.toMatchObject({ retryAfter: 30 });
    await wait(20_000);
    expect(w.opens()).toBe(1);
    expect(w.status()).toEqual({ state: 'stream_limit', retry_after_s: 5 });
    await wait(11_000);
    expect(w.opens()).toBe(2);
    expect(w.status()).toEqual({ state: 'live' });
  });

  it('webhook mode opens no stream, so nothing can give stream_limit: a refused feed leaves webhooks', async () => {
    const w = start('webhook', first('/v1/webhooks/events', 3, () => limited(30)));
    await wait(200_000);
    expect(w.requests.some((r) => r.path === '/v1/webhooks/events')).toBe(true);
    expect(w.opens()).toBe(0);
    expect(w.shown.map((s) => s.state)).not.toContain('stream_limit');
    expect(w.status()).toEqual({ state: 'webhooks' });
  });
});

/** P-58: a failed reconcile runs again after the next 5-minute job that succeeds. */
describe('a reconcile that failed', () => {
  const FIVE_MINUTES = 5 * 60_000;
  const down = { on: true };
  const unreachable: Handler = () => {
    if (down.on) throw new TypeError('fetch failed');
    return undefined;
  };
  const calls = (w: ReturnType<typeof start>, path: string) => w.requests.filter((r) => r.path === path).length;
  beforeEach(() => void (down.on = true));

  it('webhook mode, iSnap unreachable at start: the chats are read at the next job, and the job after that only refreshes', async () => {
    const w = start('webhook', unreachable);
    await wait(60_000);
    expect(w.rt.store.getState('last_synced_at')).toBeNull();
    down.on = false;
    expect(calls(w, '/v1/chats')).toBe(0);
    await wait(FIVE_MINUTES - 60_000 + 1_000);
    const chats = calls(w, '/v1/chats');
    expect(chats).toBeGreaterThan(0);
    expect(w.rt.store.getState('last_synced_at')).not.toBeNull();

    const before = { lines: calls(w, '/v1/lines/my'), attention: calls(w, '/v1/attention') };
    await wait(FIVE_MINUTES);
    expect(calls(w, '/v1/chats')).toBe(chats);
    expect([calls(w, '/v1/lines/my') - before.lines, calls(w, '/v1/attention') - before.attention]).toEqual([1, 1]);
  });

  it('when the refresh fails too, no reconcile starts', async () => {
    const w = start('webhook', unreachable);
    await wait(60_000);
    const syncing: boolean[] = [];
    w.rt.bus.subscribe((e) => void (e.type === 'status' && syncing.push(e.status.state === 'syncing')));
    await wait(3 * FIVE_MINUTES);
    expect(syncing).not.toContain(true);
    expect(calls(w, '/v1/chats')).toBe(0);
  });

  it('stream mode: it runs again while the stream stays open, until one succeeds', async () => {
    let refusals = 5; // the first run and its two retries, then the next one's first two calls
    const w = start('stream', (r) => (r.path === '/v1/chats' && refusals-- > 0 ? fail(500, 'internal_error') : undefined));
    const beat = setInterval(() => w.streams.at(-1)?.enqueue(new TextEncoder().encode('event: heartbeat\ndata: {}\n\n')), 10_000);
    await wait(60_000);
    expect(w.rt.store.getState('last_synced_at')).toBeNull();
    await wait(FIVE_MINUTES);
    expect(w.rt.store.getState('last_synced_at')).not.toBeNull();
    expect(w.opens()).toBe(1);
    clearInterval(beat);
  });

  it('does not start while the jobs are paused, also when the pause starts during the refresh', async () => {
    const w = start('webhook', unreachable, (r) => {
      // A 429 on some other call while this job's refresh is under way.
      if (r.path === '/v1/attention' && w.rt.pausedUntil === 0) w.rt.pausedUntil = Date.now() + 90_000;
      return undefined;
    });
    await wait(60_000);
    down.on = false;
    await wait(FIVE_MINUTES - 60_000 + 1_000);
    expect([calls(w, '/v1/attention'), w.rt.pausedUntil > Date.now()]).toEqual([1, true]);
    expect(calls(w, '/v1/chats')).toBe(0);
    await wait(FIVE_MINUTES);
    expect(calls(w, '/v1/chats')).toBeGreaterThan(0);
  });
});
