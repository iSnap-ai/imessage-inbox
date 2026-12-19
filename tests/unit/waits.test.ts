import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventSourceStatus } from '@/lib/backend/types';
import type { Runtime } from '@/lib/runtime';
import { IsnapBackend } from '@/lib/backend/isnap/backend';
import { createClients } from '@/lib/backend/isnap/client';
import { MAX_TIMER_MS, timerMs, waitSeconds } from '@/lib/wait';
import { fakeIsnap, ok } from '../../kit/conformance/fake-isnap/index';
import { testDeps } from '../helpers/runtime';

vi.mock('@/lib/sync/reconcile', () => ({ reconcile: vi.fn(async () => undefined) }));
const { startJobs } = await import('@/lib/sync/jobs');
const { reconcile } = await import('@/lib/sync/reconcile');

/**
 * Waits iSnap gives (retry_after, retry_after_ms) that make no sense: a
 * number too large for a timer, one too large to read (JSON makes it
 * Infinity), a negative one, a text and NaN. None may stop the jobs until a
 * restart, or make a loop that never waits.
 */
const KEY = 'isnap_test_' + '0'.repeat(64);
const HOUR = 3_600;

describe('a wait iSnap gives', () => {
  it('counts only as a finite number above zero, at most an hour', () => {
    expect([1e300, JSON.parse('9'.repeat(400)), -5, '60', Number.NaN, 0, null, undefined, {}, Infinity, -Infinity].map(waitSeconds)).toEqual([HOUR, null, null, null, null, null, null, null, null, null, null]);
    expect([0.5, 60, 3_600, 3_601].map(waitSeconds)).toEqual([0.5, 60, 3_600, 3_600]);
  });

  it('and a timer never gets a delay it cannot hold', () => {
    expect([1e303, Infinity, 2 ** 31, Number.NaN, -5_000, -Infinity, 1_500].map(timerMs)).toEqual([MAX_TIMER_MS, MAX_TIMER_MS, MAX_TIMER_MS, 0, 0, 0, 1_500]);
  });
});

describe('a 429 rate_limit_exceeded on a call', () => {
  it('reports its wait, 60 s when it makes none, at most an hour', { timeout: 20_000 }, async () => {
    for (const [value, wait] of [['1e300', HOUR], ['9'.repeat(400), 60], ['-5', 60], ['"60"', 60], ['30', 30]] as const) {
      const reported: unknown[] = [];
      const body = `{"success":false,"data":null,"error":{"status":429,"code":"rate_limit_exceeded","message":"fake","retry_after":${value}}}`;
      const clients = createClients({ apiKey: KEY, baseUrl: 'http://127.0.0.1:9', fetch: (async () => new Response(body, { status: 429, headers: { 'content-type': 'application/json' } })) as typeof fetch, onRateLimited: (s) => void reported.push(s) });
      await expect(clients.interactive.lines.listMine()).rejects.toBeTruthy();
      expect(reported.length, value.slice(0, 10)).toBeGreaterThan(0);
      expect(new Set(reported), value.slice(0, 10)).toEqual(new Set([wait]));
    }
  });
});

describe('the jobs', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(reconcile).mockClear();
  });
  let running: Runtime | null = null;
  afterEach(() => {
    running?.stopJobs?.();
    vi.useRealTimers();
  });

  /** The jobs on a backend that only hands out its two hooks. */
  async function jobs() {
    const { store, bus, deps } = testDeps();
    let pause!: (s: unknown) => void;
    let onStatus!: (s: EventSourceStatus) => void;
    const backend = {
      onRateLimited: (fn: (s: unknown) => void) => void (pause = fn),
      startEvents: (_sink: unknown, status: (s: EventSourceStatus) => void) => ((onStatus = status), { stop: () => undefined }),
    };
    const rt = { env: { mode: 'live', events: 'webhook', lineIds: [], retentionDays: 30, archiveAttachments: false }, store, bus, deps, backend, pausedUntil: 0, keyRefused: false, stopJobs: null, lines: { refresh: async () => undefined } } as unknown as Runtime;
    startJobs(rt);
    running = rt;
    await vi.advanceTimersByTimeAsync(0);
    return { rt, pause: (v: unknown) => pause(v), status: (s: EventSourceStatus) => onStatus(s) };
  }

  it('pause 60 s for a wait that makes none, at most an hour, and pausedUntil stays a time', async () => {
    const odd = [[1e300, HOUR], [JSON.parse('9'.repeat(400)), 60], [-5, 60], ['60', 60], [Number.NaN, 60]] as const;
    for (const [value, wait] of odd) {
      for (const how of ['a call', 'the opening of the stream'] as const) {
        const w = await jobs();
        if (how === 'a call') w.pause(value);
        else w.status({ state: 'rate_limited', retryAfterS: value as number });
        expect(w.rt.pausedUntil, `${how}: ${String(value).slice(0, 10)}`).toBe(Date.now() + wait * 1000);
        w.pause(30); // a later, shorter one leaves it as it is: a time, never NaN
        expect(w.rt.pausedUntil).toBe(Date.now() + wait * 1000);
        running?.stopJobs?.();
      }
    }
  });

  it('catch up once the pause is over, with one timer however often the source opens', async () => {
    const w = await jobs();
    w.pause(1e300);
    const timers = vi.getTimerCount();
    for (let i = 0; i < 1_000; i += 1) w.status({ state: 'opened' });
    expect(vi.getTimerCount()).toBe(timers + 1);
    await vi.advanceTimersByTimeAsync(HOUR * 1000 - 1_000);
    expect(reconcile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('a pause too long for a timer turns no wait into a loop', async () => {
    const w = await jobs();
    const until = Date.now() + 1e303; // what no wait from iSnap can give any more
    let reads = 0;
    Object.defineProperty(w.rt, 'pausedUntil', { get: () => (reads++, until), set: () => undefined });
    w.status({ state: 'opened' });
    const timers = vi.getTimerCount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([vi.getTimerCount(), vi.mocked(reconcile).mock.calls.length]).toEqual([timers, 0]);
    expect(reads, 'times the pause was looked at in a minute').toBeLessThan(10);
  });
});

describe('the feed', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits out a pause too long for a timer without a loop', async () => {
    const { fetch, requests } = fakeIsnap([() => ok({ items: [], has_more: false, next_cursor: null })]);
    const backend = new IsnapBackend({ apiKey: KEY, baseUrl: 'http://127.0.0.1:9', events: 'webhook', feedPollSeconds: 300, lineIds: [] }, { fetch });
    let asked = 0;
    const source = backend.startEvents(async () => undefined, () => undefined, { isSeen: () => false, getState: () => null, setState: () => undefined, pausedUntil: () => (asked++, Date.now() + 1e303) });
    await vi.advanceTimersByTimeAsync(60_000);
    source.stop();
    expect([asked, requests.length]).toEqual([1, 0]);
  });
});
