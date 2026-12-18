import { describe, expect, it, vi } from 'vitest';
import { resetDemo } from '@/scripts/kit/vectors/http-run';
import { route } from '@/scripts/kit/router';

/**
 * P-8 and P-9: JSON that is not an object is read as {} (the field checks
 * answer), and a field of the wrong type is 400 validation_failed: never 500.
 */
const send = (path: string, body: string, method = 'POST') => route(method, path, { headers: { 'content-type': 'application/json' }, body });

describe('JSON bodies that are not objects', () => {
  it('are read as {} on every JSON route', { timeout: 30_000 }, async () => {
    await resetDemo();
    const chats = (await (await route('GET', '/api/chats')).json()).items as { id: string }[];
    const lines = (await (await route('GET', '/api/lines')).json()) as { id: string }[];
    for (const body of ['null', '42', '"text"', 'true', '[]']) {
      const answers = {
        send: await send('/api/messages', body),
        lookup: await send('/api/lookup', body),
        search: await send('/api/search', body),
        reaction: await send('/api/messages/msg_Unknown0000000000000000001/reactions', body),
        card: await send(`/api/chats/${chats[0]!.id}/contact-card`, body),
        line: await send(`/api/lines/${lines[0]!.id}`, body, 'PATCH'),
        chats: await send('/api/chats', body),
        read: await send(`/api/chats/${chats[0]!.id}/read`, body),
        demo: await send('/api/demo', body),
        login: await send('/api/login', body),
      };
      const status = Object.fromEntries(Object.entries(answers).map(([k, r]) => [k, r.status]));
      expect(status, body).toEqual({ send: 400, lookup: 400, search: 200, reaction: 400, card: 400, line: 200, chats: 200, read: 200, demo: 400, login: 200 });
      expect((await answers.send.json()).error.issues, body).toEqual([{ path: 'key', code: 'invalid' }]);
    }
  });

  it('a field of the wrong type names the field, also inside a contact card', async () => {
    await resetDemo();
    const chats = (await (await route('GET', '/api/chats')).json()).items as { id: string; contact_handle: string; is_group: boolean }[];
    const avery = chats.find((c) => c.contact_handle === '+12025550110' && !c.is_group)!.id;
    const issues = async (path: string, body: unknown) => (await (await send(path, JSON.stringify(body))).json()).error.issues;
    expect(await issues('/api/messages', { key: 'kit-json-0001', chat_id: avery, body: 'x', priority: 'yes' })).toEqual([{ path: 'priority', code: 'invalid' }]);
    expect(await issues('/api/messages', { key: 'kit-json-0002', chat_id: avery, body: 'x', effect: 'confetti' })).toEqual([{ path: 'effect', code: 'invalid' }]);
    expect(await issues(`/api/chats/${avery}/contact-card`, { key: 'kit-json-0003', card: { first_name: 'A', emails: [1] } })).toEqual([{ path: 'card.emails', code: 'invalid' }]);
    expect(await issues(`/api/chats/${avery}/read`, { manual: 'yes' })).toEqual([{ path: 'manual', code: 'invalid' }]);
    expect((await send('/api/demo', JSON.stringify({ action: 'inbound', chat_id: 5 }))).status).toBe(400);
  });

  it('an effect is its type and name: any other shape is 400, and a body nested very deep is never 500', async () => {
    await resetDemo();
    const chats = (await (await route('GET', '/api/chats')).json()).items as { id: string; contact_handle: string; is_group: boolean }[];
    const avery = chats.find((c) => c.contact_handle === '+12025550110' && !c.is_group)!.id;
    const deep = '{"a":'.repeat(20_000) + '1' + '}'.repeat(20_000);
    const post = (n: number, rest: string) => send('/api/messages', `{"key":"kit-deep-000${n}","chat_id":"${avery}","body":"x",${rest}}`);
    expect((await (await post(1, `"effect":{"type":5,"name":"slam"}`)).json()).error.issues).toEqual([{ path: 'effect.type', code: 'invalid' }]);
    expect((await (await post(2, `"effect":{"type":"bubble","name":${deep}}`)).json()).error.issues).toEqual([{ path: 'effect.name', code: 'invalid' }]);
    const extra = await post(3, `"effect":{"type":"bubble","name":"slam","more":${deep}}`); // a field we do not know is ignored
    expect([extra.status, (await extra.json()).message.effect]).toEqual([202, { type: 'bubble', name: 'slam' }]);
    expect((await post(4, `"other":${deep}`)).status).toBe(202);
    expect((await send('/api/search', '['.repeat(20_000) + ']'.repeat(20_000))).status).toBe(200);
  });
});

describe('the size of a body (P-9)', () => {
  /** A JSON body of exactly `bytes` bytes: spaces change nothing. */
  const padded = (json: string, bytes: number) => json + ' '.repeat(bytes - Buffer.byteLength(json));
  const status = async (path: string, body: BodyInit, headers: Record<string, string> = {}) => {
    const answer = await route('POST', path, { headers, body });
    return `${answer.status} ${((await answer.json()) as { error?: { code: string } }).error?.code ?? 'ok'}`;
  };

  it('4,000,000 bytes pass, one more is 400 invalid_json, where the body is optional too', async () => {
    await resetDemo();
    const chats = (await (await route('GET', '/api/chats')).json()).items as { id: string }[];
    for (const [path, json] of [['/api/search', '{"terms":"x"}'], ['/api/chats', '{}'], [`/api/chats/${chats[0]!.id}/read`, '{}']] as const) {
      expect(await status(path, padded(json, 4_000_000)), path).toBe('200 ok');
      expect(await status(path, padded(json, 4_000_001)), path).toBe('400 invalid_json');
    }
    expect(await status('/api/search', `{"terms":"${'é'.repeat(2_000_000)}"}`), 'bytes, not characters').toBe('400 invalid_json');
  });

  it('signing in reads no more than that either', async () => {
    vi.stubEnv('APP_PASSWORD', 'conformance-pass');
    try {
      const right = JSON.stringify({ password: 'conformance-pass' });
      expect(await status('/api/login', padded(right, 4_000_001))).toBe('400 invalid_json');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('counts a body that states no length, and reads no further than the limit', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (sent >= 6_000_000) return c.close();
        if (sent > 4_200_000) await new Promise((r) => setTimeout(r, 5));
        sent += 100_000;
        c.enqueue(new Uint8Array(100_000).fill(32));
      },
    });
    expect(await status('/api/search', endless)).toBe('400 invalid_json');
    expect(sent).toBeLessThan(4_600_000);
  });

  it('a body is JSON whatever its Content-Type says', async () => {
    await resetDemo();
    for (const headers of [{ 'content-type': 'application/x-www-form-urlencoded' }, { 'content-type': 'text/plain' }, { 'content-type': 'not a type' }, {}] as Record<string, string>[]) {
      const answer = await route('POST', '/api/search', { headers, body: new TextEncoder().encode('{"terms":5}') });
      expect((await answer.json()).error.issues, JSON.stringify(headers)).toEqual([{ path: 'terms', code: 'invalid' }]);
    }
  });
});
