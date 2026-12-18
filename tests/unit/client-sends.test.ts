import { afterEach, describe, expect, it, vi } from 'vitest';

const calls: { key: string; body?: string; at: number }[] = [];
let next: (body: { key: string; body?: string }) => Promise<unknown> = async () => ({});

vi.mock('@/client/api', async (orig) => {
  const real = (await orig()) as typeof import('@/client/api');
  return {
    ...real,
    api: {
      send: (body: { key: string; body?: string }) => {
        calls.push({ key: body.key, body: body.body, at: Date.now() });
        return next(body);
      },
      chat: async () => ({}),
    },
  };
});

const { send, retry, edit, discard, newKey } = await import('@/client/sends');
const { liveStore } = await import('@/client/live');
const { ApiFailure } = await import('@/client/api');

const out = (body: string) => ({ chatId: 'chat_1', lineId: 'line_1', to: '+12025550110', body, attachmentIds: [], attachmentNames: [], replyTo: null, options: {} });
const ok = (key: string) => ({ message: { id: `msg_${key}`, inbox_send_id: key, chat_id: 'chat_1' }, chat_id: 'chat_1' });
const refusal = (status: number, code: string, retry_after: number | null = null) =>
  new ApiFailure({ status, code, kind: 'api', trace_id: 't', request_id: 'r', retry_after, issues: [] });

afterEach(() => {
  calls.length = 0;
  vi.useRealTimers();
  liveStore.set({ pending: {}, messages: {} });
});

describe('the key of a send', () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  afterEach(() => vi.unstubAllGlobals());

  it('is a version 4 UUID, also where the page has no crypto.randomUUID (plain http)', async () => {
    expect(newKey()).toMatch(uuid);
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array<ArrayBuffer>) => real.getRandomValues(a) });
    const keys = new Set(Array.from({ length: 200 }, newKey));
    expect(keys.size).toBe(200);
    for (const key of keys) expect(key).toMatch(uuid);
    for (const fill of [0x00, 0xff]) {
      vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => a.fill(fill) });
      expect(newKey()).toMatch(uuid);
    }
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array<ArrayBuffer>) => real.getRandomValues(a) });
    next = async (b) => ok(b.key);
    expect(await send(out('Over plain http'))).not.toBeNull();
    expect(calls[0]!.key).toMatch(uuid);
  });
});

describe('client sends (P-40)', () => {
  it('Try again re-posts the same key; Edit and a new send make a new key', async () => {
    next = async () => Promise.reject(refusal(429, 'hourly_limit_exceeded', 3600));
    await send(out('Hello'));
    const [first] = calls;
    expect(liveStore.get().pending[first!.key]?.state).toBe('failed');
    next = async (b) => ok(b.key);
    await retry(first!.key);
    expect(calls[1]!.key).toBe(first!.key);
    expect(liveStore.get().pending[first!.key]).toBeUndefined();

    next = async () => Promise.reject(refusal(403, 'outbound_first_forbidden'));
    await send(out('Edit me'));
    const refused = calls[2]!.key;
    expect(edit(refused)).toBe('Edit me');
    next = async (b) => ok(b.key);
    await send(out('Edit me, edited'));
    expect(calls[3]!.key).not.toBe(refused);
  });

  it('Discard drops the bubble', async () => {
    next = async () => Promise.reject(refusal(400, 'bad_request'));
    await send(out('Nope'));
    discard(calls[0]!.key);
    expect(Object.keys(liveStore.get().pending)).toHaveLength(0);
  });

  it('sends in one chat wait for the previous POST', async () => {
    let release: () => void = () => undefined;
    next = (b) => (b.body === 'one' ? new Promise((r) => (release = () => r(ok(b.key)))) : Promise.resolve(ok(b.key)));
    const a = send(out('one'));
    const b = send(out('two'));
    await new Promise((r) => setTimeout(r, 10));
    expect(calls.map((c) => c.body)).toEqual(['one']);
    release();
    await Promise.all([a, b]);
    expect(calls.map((c) => c.body)).toEqual(['one', 'two']);
  });

  it('a 429 with retry_after ≤ 60 s is retried by itself with the same key', async () => {
    vi.useFakeTimers();
    let n = 0;
    next = async (b) => (n++ === 0 ? Promise.reject(refusal(429, 'rate_limit_exceeded', 30)) : ok(b.key));
    await send(out('Later'));
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.key).toBe(calls[0]!.key);
  });
});
