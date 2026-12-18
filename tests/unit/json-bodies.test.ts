import { describe, expect, it } from 'vitest';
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
