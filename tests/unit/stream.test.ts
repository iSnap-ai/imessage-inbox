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

function harness(responses: ((init: RequestInit | undefined) => Response | Promise<Response>)[], heartbeatTimeoutMs = 40, pausedUntil?: number) {
  const statuses: EventSourceStatus['state'][] = [];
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
    sink: async (raw) => void events.push(raw),
    onStatus: (s) => void statuses.push(s.state),
    heartbeatTimeoutMs,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    pausedUntil: pausedUntil === undefined ? undefined : () => pausedUntil,
  });
  return { consumer, statuses, sleeps, events, calls: () => i };
}

describe('stream consumer', () => {
  it('reconnects when no frame arrives for the heartbeat timeout, and reports opened each time', async () => {
    const h = harness([(init) => streamResponse(['event: heartbeat\ndata: {"ts":1}\n\n'], init?.signal), (init) => streamResponse([], init?.signal)]);
    await h.consumer.run();
    expect(h.calls()).toBeGreaterThanOrEqual(2);
    expect(h.statuses.filter((s) => s === 'opened').length).toBe(2); // reconcile after each open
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
