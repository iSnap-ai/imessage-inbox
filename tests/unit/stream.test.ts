import { describe, expect, it } from 'vitest';
import { StreamConsumer, streamUrl } from '@/lib/backend/isnap/stream';
import type { EventSourceStatus } from '@/lib/backend/types';

const enc = new TextEncoder();

/** A response whose body sends these chunks, then stays open until aborted. */
function streamResponse(chunks: string[], signal?: AbortSignal | null, close = false): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      if (close) controller.close();
      signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function harness(responses: ((init: RequestInit | undefined) => Response | Promise<Response>)[], heartbeatTimeoutMs = 40, pausedUntil?: number, sinkMs = 0) {
  const statuses: EventSourceStatus['state'][] = [];
  const reported: EventSourceStatus[] = [];
  const sleeps: number[] = [];
  const events: string[] = [];
  let i = 0;
  let clock = 1_000_000;
  const consumer = new StreamConsumer({
    baseUrl: 'http://localhost:9',
    apiKey: 'isnap_test_' + '0'.repeat(64),
    fetch: (async (_url: unknown, init?: RequestInit) => {
      const next = responses[Math.min(i, responses.length - 1)]!;
      i += 1;
      if (i > responses.length) {
        consumer.stop();
        throw new Error('done');
      }
      return next(init);
    }) as typeof fetch,
    sink: async (raw) => {
      if (sinkMs) await new Promise((r) => setTimeout(r, sinkMs));
      events.push(raw);
    },
    onStatus: (s) => void (statuses.push(s.state), reported.push(s)),
    heartbeatTimeoutMs,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    pausedUntil: pausedUntil === undefined ? undefined : () => pausedUntil,
  });
  return { consumer, statuses, reported, sleeps, events, calls: () => i };
}

describe('stream consumer', () => {
  it('reconnects when no frame arrives for the heartbeat timeout, and reports opened each time', async () => {
    const h = harness([(init) => streamResponse(['event: heartbeat\ndata: {"ts":1}\n\n'], init?.signal), (init) => streamResponse([], init?.signal)]);
    await h.consumer.run();
    expect(h.calls()).toBeGreaterThanOrEqual(2);
    expect(h.statuses.filter((s) => s === 'opened').length).toBe(2); // reconcile after each open
  });

  it('does not count the time an event takes as silence, and counts again when it is done', async () => {
    const data = (n: number) => `data: {"n":${n}}\n\n`;
    // Each event takes three times the limit, and each frame comes in a chunk of its own.
    const slow = harness([() => streamResponse([data(1), data(2), 'event: heartbeat\ndata: {}\n\n', data(3), data(4)], null, true)], 40, undefined, 120);
    await slow.consumer.run();
    expect(slow.events).toEqual(['{"n":1}', '{"n":2}', '{"n":3}', '{"n":4}']);

    const aborted = { first: 0 };
    const started = Date.now();
    const open = harness([
      (init) => (init?.signal?.addEventListener('abort', () => (aborted.first = Date.now() - started)), streamResponse([data(1), data(2), data(3)], init?.signal)),
      () => streamResponse([data(4)], null, true),
    ], 40, undefined, 120);
    await open.consumer.run();
    expect(open.events).toEqual(['{"n":1}', '{"n":2}', '{"n":3}', '{"n":4}']);
    expect(open.statuses.filter((s) => s === 'opened'), 'one connection for the first three, then silence').toHaveLength(2);
    expect(aborted.first, 'ms until the silent connection is given up').toBeGreaterThan(3 * 120);
  });

  it('gives up an opening that gets no answer in time, as for a dropped connection', async () => {
    const until = (signal: AbortSignal | null | undefined) => new Promise<never>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    const h = harness([
      (init) => until(init?.signal), // takes the connection and never answers
      (init) => until(init?.signal),
      (init) => new Response(streamResponse(['{"success":'], init?.signal).body, { status: 429 }), // a refusal that never ends
      () => streamResponse(['data: {"n":1}\n\n'], null, true),
    ]);
    await h.consumer.run();
    expect(h.sleeps.slice(0, 3)).toEqual([1_000, 2_000, 4_000]);
    expect(h.statuses.slice(0, 4)).toEqual(['reconnecting', 'reconnecting', 'stream_limit', 'opened']);
    expect(h.events).toEqual(['{"n":1}']);
  });

  it('passes event frames to the sink in order', async () => {
    const h = harness([() => streamResponse(['id: evt_1\ndata: {"n":1}\n\n', 'id: evt_2\ndata: {"n":2}\n\n'], null, true)]);
    await h.consumer.run();
    expect(h.events).toEqual(['{"n":1}', '{"n":2}']);
  });

  it('waits retry_after_ms on reconnect_required', async () => {
    const h = harness([() => streamResponse(['event: reconnect_required\ndata: {"retry_after_ms":2500}\n\n']), () => streamResponse([], null, true)]);
    await h.consumer.run();
    expect(h.sleeps[0]).toBe(2500);
  });

  it('backs off on a reconnect_required whose data is not JSON, and keeps going', async () => {
    const h = harness([() => streamResponse(['event: reconnect_required\ndata: soon\n\n']), () => streamResponse(['data: {"n":1}\n\n'], null, true)]);
    await h.consumer.run();
    expect(h.sleeps[0]).toBe(1000);
    expect(h.events).toEqual(['{"n":1}']);
  });

  it('does not open while the jobs are paused after a 429, then opens', async () => {
    const h = harness([() => streamResponse(['data: {"n":1}\n\n'], null, true)], 40, 1_000_000 + 30_000);
    await h.consumer.run();
    expect(h.sleeps[0]).toBe(30_000);
    expect(h.events).toEqual(['{"n":1}']);
  });

  it('keeps a path prefix of the base URL', () => {
    expect(streamUrl('https://gateway.example.com/isnap/', 'line_1').href).toBe('https://gateway.example.com/isnap/v1/webhooks/events/stream?event=*&line_id=line_1');
    expect(streamUrl('http://127.0.0.1:4010').href).toBe('http://127.0.0.1:4010/v1/webhooks/events/stream?event=*');
  });

  it('stops for good on key_revoked and on 401', async () => {
    const a = harness([() => streamResponse(['event: key_revoked\ndata: {"code":"api_key_revoked"}\n\n']), () => streamResponse([])]);
    await a.consumer.run();
    expect(a.statuses.at(-1)).toBe('auth_error');
    expect(a.calls()).toBe(1);
    const b = harness([() => new Response('{}', { status: 401 })]);
    await b.consumer.run();
    expect(b.statuses).toEqual(['auth_error']);
    expect(b.calls()).toBe(1);
  });

  it('waits error.retry_after on 429 rate_limit_exceeded and pauses jobs', async () => {
    const limited = () => new Response(JSON.stringify({ success: false, error: { code: 'rate_limit_exceeded', retry_after: 60 } }), { status: 429 });
    const h = harness([limited, () => streamResponse([], null, true)]);
    await h.consumer.run();
    expect(h.statuses[0]).toBe('rate_limited');
    expect(h.sleeps[0]).toBe(60_000);
  });

  it('backs off exponentially on event_stream_limit_exceeded, 5xx and drops, and resets after an open', async () => {
    const tooMany = () => new Response(JSON.stringify({ success: false, error: { code: 'event_stream_limit_exceeded' } }), { status: 429 });
    const fail = () => new Response('', { status: 503 });
    const h = harness([tooMany, fail, fail, () => streamResponse([], null, true), fail]);
    await h.consumer.run();
    expect(h.sleeps.slice(0, 4)).toEqual([1000, 2000, 4000, 1000]);
    expect(h.statuses).toContain('stream_limit');
  });
});

/**
 * Waits iSnap gives that make no sense: a number too large for a timer, one
 * too large to read (JSON makes it Infinity), a negative one, a text and NaN.
 * None ends the loop, none makes it reopen at once.
 */
describe('a wait from iSnap that makes no sense', () => {
  /** The values as they stand in the JSON iSnap sends; NaN is no JSON, so it is a body that cannot be read. */
  const ODD = { '1e300': '1e300', '400 digits': '9'.repeat(400), '-5': '-5', '"60"': '"60"', NaN: 'NaN' } as const;
  const limited = (code: string, value: string) => () => new Response(`{"success":false,"error":{"code":"${code}","retry_after":${value}}}`, { status: 429 });
  const frame = (value: string) => () => streamResponse([`event: reconnect_required\ndata: {"retry_after_ms":${value}}\n\n`]);
  const then = () => streamResponse(['data: {"n":1}\n\n'], null, true);

  it('a 429 rate_limit_exceeded waits 60 s, at most an hour, and pauses the jobs as long', async () => {
    for (const [name, value] of Object.entries(ODD)) {
      const h = harness([limited('rate_limit_exceeded', value), then]);
      await h.consumer.run();
      const wait = name === '1e300' ? 3_600 : 60;
      expect([h.reported[0], h.sleeps[0], h.events], name).toEqual([{ state: name === 'NaN' ? 'stream_limit' : 'rate_limited', retryAfterS: name === 'NaN' ? null : wait }, name === 'NaN' ? 1_000 : wait * 1000, ['{"n":1}']]);
    }
  });

  it('another 429 backs off, or waits at most an hour', async () => {
    for (const [name, value] of Object.entries(ODD)) {
      const h = harness([limited('event_stream_limit_exceeded', value), then]);
      await h.consumer.run();
      expect([h.reported[0], h.sleeps[0], h.events], name).toEqual([{ state: 'stream_limit', retryAfterS: name === '1e300' ? 3_600 : null }, name === '1e300' ? 3_600_000 : 1_000, ['{"n":1}']]);
    }
  });

  it('reconnect_required waits at most an hour, and backs off as for a drop when its wait is missing or makes no sense', async () => {
    for (const [name, value] of [...Object.entries(ODD), ['0', '0'], ['null', 'null']]) {
      const h = harness([frame(value!), then]);
      await h.consumer.run();
      expect([h.sleeps[0], h.events], name).toEqual([name === '1e300' ? 3_600_000 : 1_000, ['{"n":1}']]);
    }
    const missing = harness([() => streamResponse(['event: reconnect_required\ndata: {}\n\n']), () => streamResponse(['event: reconnect_required\ndata: {}\n\n']), then]);
    await missing.consumer.run();
    expect(missing.sleeps.slice(0, 2), 'like a drop: a good open starts the back-off again').toEqual([1_000, 1_000]);
  });

  it('a pause too long for a timer does not turn the wait into a loop', async () => {
    let asked = 0;
    let opens = 0;
    const consumer = new StreamConsumer({
      baseUrl: 'http://localhost:9',
      apiKey: 'isnap_test_' + '0'.repeat(64),
      fetch: (async () => (opens++, then())) as unknown as typeof fetch,
      sink: async () => undefined,
      onStatus: () => undefined,
      pausedUntil: () => (asked++, Date.now() + 1e303),
    });
    const running = consumer.run();
    await new Promise((r) => setTimeout(r, 200));
    consumer.stop();
    await running;
    expect([asked, opens]).toEqual([1, 0]);
  });
});
