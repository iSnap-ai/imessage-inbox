import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IsnapBackend } from '@/lib/backend/isnap/backend';
import { LineSync, type Runtime } from '@/lib/runtime';
import { startJobs } from '@/lib/sync/jobs';
import { reconcile } from '@/lib/sync/reconcile';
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

/** P-31: in webhook mode no stream reports a refused key, so the lines refresh does. */
describe('a key iSnap refuses', () => {
  const FIVE_MINUTES = 5 * 60_000;
  const key = { refused: false };
  const gate: Handler = () => (key.refused ? fail(401, 'unauthorized') : undefined);
  beforeEach(() => void (key.refused = false));

  it('webhook mode, at start: auth_error stays when the event source starts, until a refresh succeeds', async () => {
    key.refused = true;
    const w = start('webhook', gate);
    await wait(60_000);
    expect(w.status()).toEqual({ state: 'auth_error' });
    expect(w.shown.map((s) => s.state)).not.toContain('webhooks');
    key.refused = false;
    await wait(FIVE_MINUTES);
    expect(w.status()).toEqual({ state: 'webhooks' });
    expect(w.rt.store.getState('last_synced_at')).not.toBeNull(); // and the reconcile that failed ran again
  });

  it.each(['job', 'reconcile'] as const)('webhook mode, later: a 401 on the lines refresh of a %s gives auth_error', async (from) => {
    const w = start('webhook', gate);
    await wait(60_000);
    expect(w.status()).toEqual({ state: 'webhooks' });
    key.refused = true;
    if (from === 'reconcile') await reconcile(w.rt);
    else await wait(FIVE_MINUTES);
    expect(w.status()).toEqual({ state: 'auth_error' });
    key.refused = false;
    await wait(FIVE_MINUTES);
    expect(w.status()).toEqual({ state: 'webhooks' });
  });

  it('webhook mode: another failure, or a 401 on another call, is not a refused key', async () => {
    const w = start('webhook', first(`/v1/lines/${FAKE_LINE.id}/quota`, 1, () => fail(401, 'unauthorized')), first('/v1/lines/my', 3, () => fail(500, 'internal_error')));
    await wait(60_000);
    await expect(w.backend.lineQuota(FAKE_LINE.id)).rejects.toMatchObject({ status: 401 });
    expect(w.shown.map((s) => s.state)).not.toContain('auth_error');
  });

  it('stream mode: the stream reports it, and a refused refresh later changes nothing', async () => {
    const w = start('stream', (r) => (r.path === '/v1/lines/my' ? gate(r) : undefined));
    const beat = setInterval(() => w.streams.at(-1)?.enqueue(new TextEncoder().encode('event: heartbeat\ndata: {}\n\n')), 10_000);
    await wait(60_000);
    key.refused = true;
    await wait(FIVE_MINUTES);
    expect(w.status()).toEqual({ state: 'live' });
    clearInterval(beat);
  });
});

describe('a pause in webhook mode', () => {
  const times = (w: ReturnType<typeof start>, path: string) => w.requests.filter((r) => r.path === path).length;

  it('the reconcile at start waits for its end', async () => {
    const w = start('webhook', first('/v1/lines/my', 3, () => limited(20)));
    await wait(40_100); // the third refusal: the source has started, the pause runs for 20 s more
    expect(w.status()).toEqual({ state: 'webhooks' });
    expect(w.rt.pausedUntil).toBeGreaterThan(Date.now());
    await wait(19_000);
    expect(w.requests.map((r) => r.path)).toEqual(['/v1/lines/my', '/v1/lines/my', '/v1/lines/my']);
    await wait(2_000);
    expect(w.rt.store.getState('last_synced_at')).not.toBeNull();
  });

  it('a feed poll that falls in it runs when it ends, and the interval starts again from there (P-57)', async () => {
    const w = start('webhook');
    const feed = '/v1/webhooks/events';
    await wait(1_000);
    expect(times(w, feed)).toBe(1);
    await wait(250_000);
    w.rt.pausedUntil = Date.now() + 100_000; // over the poll due at 300 s
    await wait(99_000);
    expect(times(w, feed)).toBe(1);
    await wait(2_000);
    expect(times(w, feed)).toBe(2);
    await wait(298_000);
    expect(times(w, feed)).toBe(2);
    await wait(3_000);
    expect(times(w, feed)).toBe(3);
  });
});

describe('reconcile', () => {
  it('runs one at a time, also when Next.js loaded its module twice (the jobs and the routes)', async () => {
    const w = start('webhook');
    await wait(1_000);
    vi.resetModules();
    const copy = await import('@/lib/sync/reconcile');
    expect(copy.reconcile).not.toBe(reconcile);
    const from = w.requests.length;
    await Promise.all([reconcile(w.rt), copy.reconcile(w.rt)]);
    const steps = w.requests.slice(from).map((r) => r.path);
    expect(steps.filter((p) => p === '/v1/lines/my')).toHaveLength(2); // the second asks for one more run
    expect(steps.indexOf('/v1/attention')).toBeLessThan(steps.lastIndexOf('/v1/lines/my'));
  });

  it('the first one reads every page of the chats that moved meanwhile (P-58)', async () => {
    const chat = (n: number) => ({ id: `chat_Moved${String(n).padStart(20, '0')}`, line_id: FAKE_LINE.id, contact_handle: `+1202555${String(100 + n).padStart(4, '0')}`, is_group: false, member_count: null, outbound_number: null, last_message_at: '2026-12-01T10:00:00.000Z', health: null });
    const pages: Record<string, unknown> = { first: { items: [chat(1)], has_more: true, next_cursor: 'p2' }, p2: { items: [chat(2)], has_more: true, next_cursor: 'p3' }, p3: { items: [chat(3)], has_more: false, next_cursor: null } };
    const w = start('webhook', (r) => (r.path === '/v1/chats' && r.query.since ? ok(pages[r.query.cursor ?? 'first']) : undefined));
    await wait(1_000);
    expect(w.rt.store.listChats({}).items.map((c) => c.id).sort()).toEqual([chat(1).id, chat(2).id, chat(3).id]);
  });
});
