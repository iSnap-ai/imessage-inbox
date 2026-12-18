import { readFileSync } from 'node:fs';
import type { APIRequestContext, APIResponse } from '@playwright/test';
import { expect, resetDemo, test } from '../lib/conformance.ts';
import { definition, errorsText, multipart, operation, problems, raw, routes } from '../lib/contract.ts';
import { cacheProblem, mediaTypeProblem } from '../lib/headers.ts';

/**
 * The server API against the written contract, in demo mode: every
 * operation of kit/contract/routes.json answers with its schema from
 * kit/schemas/view.schema.json (strict: no extra field, `T | null` present,
 * `?:` fields left out rather than null), every `*_at` value is UTC with
 * milliseconds, errors use the one envelope, and kit/vectors/http-cases.json
 * replays with the recorded answers.
 */
type Chat = { id: string; contact_handle: string; is_group: boolean };
type Line = { id: string; phone_number: string };
type Message = { id: string; attachments: { id: string }[] };

const AVERY = '+12025550110';

/** Calls one operation and checks the answer against routes.json; returns the parsed body. */
async function check(request: APIRequestContext, id: string, path: string, init: { method?: string; data?: unknown; multipart?: Record<string, { name: string; mimeType: string; buffer: Buffer }> } = {}) {
  const op = operation(id);
  const method = init.method ?? op.method;
  const res: APIResponse = await request.fetch(path, { method, data: init.data as never, multipart: init.multipart as never });
  const status = res.status();
  const text = await res.text();
  expect(op.responses[String(status)], `${method} ${path}: status ${status} ${text.slice(0, 300)}`).toBeDefined();
  expect(mediaTypeProblem(res.headers()['content-type'], 'application/json'), `${method} ${path}`).toBeNull();
  if (id !== 'appHealth') expect(cacheProblem(res.headers()['cache-control'], 'no-store'), `${method} ${path}`).toBeNull();
  const body = JSON.parse(text);
  expect(problems(op, status, body), `${method} ${path}`).toEqual([]);
  return body;
}

test.describe('api-schema', () => {
  test.beforeEach(async ({ request }) => {
    await resetDemo(request);
  });

  test('every read answers with its schema', async ({ request }) => {
    test.setTimeout(180_000);
    const app = await check(request, 'getApp', '/api/app');
    await check(request, 'appHealth', '/api/app-health');
    await check(request, 'getStatus', '/api/status');
    await check(request, 'getStatus', '/api/status?fleet=1');
    const lines = (await check(request, 'listLines', '/api/lines')) as Line[];
    expect(lines.map((l) => l.id)).toEqual((app.lines as Line[]).map((l) => l.id));
    await check(request, 'listAttention', '/api/attention');
    await check(request, 'listWebhooks', '/api/settings/webhooks');
    await check(request, 'demoCalls', '/api/demo');
    for (const l of lines) {
      await check(request, 'getLine', `/api/lines/${l.id}`);
      for (const [id, sub] of [['lineHealth', 'health'], ['lineQuota', 'quota'], ['lineConfig', 'config'], ['lineQueue', 'queue'], ['lineReport', 'report'], ['lineScore', 'score']] as const) {
        await check(request, id, `/api/lines/${l.id}/${sub}`);
      }
    }
    const page = await check(request, 'listChats', '/api/chats');
    const chats = page.items as Chat[];
    expect(chats.length).toBeGreaterThan(0);
    for (const c of chats) {
      await check(request, 'getChat', `/api/chats/${c.id}`);
      await check(request, 'chatParticipants', `/api/chats/${c.id}/participants`);
      const thread = await check(request, 'chatMessages', `/api/chats/${c.id}/messages`);
      for (const m of thread.items as Message[]) {
        await check(request, 'getMessage', `/api/messages/${m.id}`);
        for (const a of m.attachments) {
          const res = await request.get(`/api/files/${a.id}`);
          expect([200, 410], `GET /api/files/${a.id}`).toContain(res.status());
        }
      }
    }
    // The second page of the conversation list, when there is one.
    if (page.next_cursor) await check(request, 'listChats', `/api/chats?cursor=${encodeURIComponent(page.next_cursor)}`);
  });

  test('every write answers with its schema', async ({ request }) => {
    const chats = (await (await request.get('/api/chats')).json()).items as Chat[];
    const avery = chats.find((c) => c.contact_handle === AVERY && !c.is_group)!;
    const line = ((await (await request.get('/api/lines')).json()) as Line[])[0]!;
    await check(request, 'searchChats', '/api/chats', { data: { search: 'Avery' } });
    await check(request, 'markRead', `/api/chats/${avery.id}/read`, { data: {} });
    await check(request, 'markUnread', `/api/chats/${avery.id}/read`);
    await check(request, 'typingStart', `/api/chats/${avery.id}/typing`);
    await check(request, 'typingStop', `/api/chats/${avery.id}/typing`);
    const sent = await check(request, 'send', '/api/messages', { data: { key: 'conformance-0001', chat_id: avery.id, body: 'Conformance check' } });
    await check(request, 'cancelMessage', `/api/messages/${sent.message.id}`);
    await check(request, 'shareContactCard', `/api/chats/${avery.id}/contact-card`, { data: { key: 'conformance-0002', card: { first_name: 'Avery', phone_numbers: [AVERY] } } });
    await check(request, 'lookup', '/api/lookup', { data: { handle: '+12025550150' } });
    await check(request, 'search', '/api/search', { data: { terms: 'PM' } });
    await check(request, 'patchLine', `/api/lines/${line.id}`, { data: { label: 'Front desk' } });
    await check(request, 'patchLine', `/api/lines/${line.id}`, { data: { label: null } });
    const thread = (await (await request.get(`/api/chats/${avery.id}/messages`)).json()).items as { id: string; direction: string; service: string | null }[];
    const target = thread.find((m) => m.direction === 'inbound' && m.service === 'iMessage') ?? thread[0]!;
    await check(request, 'addReaction', `/api/messages/${target.id}/reactions`, { data: { type: 'love' } });
    await check(request, 'removeReaction', `/api/messages/${target.id}/reactions`);
    const up = await check(request, 'upload', '/api/attachments', { multipart: { file: { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') } } });
    await check(request, 'attachmentStatus', `/api/attachments/${up.attachmentId}`);
    await check(request, 'demoAction', '/api/demo', { data: { action: 'inbound', chat_id: avery.id } });
    await check(request, 'login', '/api/login', { data: { password: 'anything' } });
    await check(request, 'logout', '/api/logout');
  });

  test('webhook actions answer with their schema', { tag: '@optional:webhook_admin' }, async ({ request }) => {
    await check(request, 'webhookAction', '/api/settings/webhooks', { data: { action: 'reconcile' } });
  });

  test('a file of 12 MB arrives whole', async ({ request, baseURL }) => {
    const bytes = 12_000_000;
    const form = multipart([{ name: 'file', filename: 'clip.mp4', content_type: 'video/mp4', bytes: Buffer.alloc(bytes, 7) }]);
    const a = await raw(baseURL!, 'POST', '/api/attachments', { 'content-type': form.type }, form.body);
    expect(a.status, a.body.toString('utf8').slice(0, 200)).toBe(201);
    const { attachmentId } = JSON.parse(a.body.toString('utf8')) as { attachmentId: string };
    const file = await check(request, 'attachmentStatus', `/api/attachments/${attachmentId}`);
    expect(file.size_bytes).toBe(bytes);
  });

  test('errors use the one envelope, with known codes', async ({ request }) => {
    const avery = ((await (await request.get('/api/chats')).json()).items as Chat[]).find((c) => c.contact_handle === AVERY && !c.is_group)!;
    const cases: [string, string, string, unknown][] = [
      ['unknownApi', 'GET', '/api/nothing-here', undefined],
      ['getChat', 'GET', '/api/chats/chat_Unknown000000000000000001', undefined],
      ['getLine', 'GET', '/api/lines/line_Unknown000000000000000001', undefined],
      ['getMessage', 'GET', '/api/messages/msg_Unknown0000000000000000001', undefined],
      ['send', 'POST', '/api/messages', '{"key":'],
      ['send', 'POST', '/api/messages', { key: 'short', chat_id: avery.id, body: 'x' }],
      ['send', 'POST', '/api/messages', { key: 'conformance-0003', chat_id: 'chat_Unknown000000000000000001', body: 'x' }],
      ['lookup', 'POST', '/api/lookup', {}],
      ['addReaction', 'POST', '/api/messages/msg_Unknown0000000000000000001/reactions', { type: 'wink' }],
      ['demoAction', 'POST', '/api/demo', { action: 'explode' }],
    ];
    const envelope = definition('ApiErrorBody');
    for (const [id, method, path, data] of cases) {
      const op = operation(id);
      const res = await request.fetch(path, { method, data: data as never, headers: typeof data === 'string' ? { 'content-type': 'application/json' } : undefined });
      const body = await res.json();
      const where = `${method} ${path} ${JSON.stringify(data) ?? ''}`.slice(0, 120);
      expect(envelope(body), `${where}: ${errorsText(envelope)}`).toBe(true);
      expect(body.error.status, where).toBe(res.status());
      expect(cacheProblem(res.headers()['cache-control'], 'no-store'), where).toBeNull();
      expect([...op.errors, ...routes.conventions.common_errors], where).toContain(body.error.code);
      expect(body.error.kind, where).toBe('app');
    }
    // A foreign Origin is refused before the route runs.
    const res = await request.post('/api/messages', { data: {}, headers: { origin: 'https://elsewhere.example.com' } });
    expect(res.status()).toBe(403);
    expect((await res.json()).error.code).toBe('bad_origin');
  });

  test('http-cases.json replays with the recorded answers', async ({ request, baseURL }) => {
    test.setTimeout(120_000);
    type Case = {
      name: string;
      method: string;
      path: string;
      headers: Record<string, string>;
      body: { json: unknown } | { text: string } | { multipart: { name: string; filename: string; content_type: string; content_base64: string }[] } | null;
      expect: { status: number; code: string | null; issues: { path: string; code: string }[] | null; count?: number };
    };
    const { cases } = JSON.parse(readFileSync(new URL('../../vectors/http-cases.json', import.meta.url), 'utf8')) as { cases: Case[] };
    const features = ((await (await request.get('/api/app')).json()).app.features ?? []) as string[];
    const chats = (await (await request.get('/api/chats')).json()).items as Chat[];
    const lines = (await (await request.get('/api/lines')).json()) as Line[];
    // {{host}}: the Host header these requests carry (host and port of the server).
    const host = new URL(baseURL!).host;
    const resolve = (text: string) =>
      text
        .replaceAll('{{host}}', host)
        .replace(/\{\{chat:([^}]+)\}\}/g, (_, h: string) => chats.find((c) => c.contact_handle === h && c.is_group === (h === '+12025550113'))!.id)
        .replace(/\{\{line:([^}]+)\}\}/g, (_, p: string) => lines.find((l) => l.phone_number === p)!.id);
    const results: string[] = [];
    for (const c of cases) {
      // Without webhook_admin, POST /api/settings/webhooks is not part of the server.
      if (c.path === '/api/settings/webhooks' && c.method === 'POST' && !features.includes('webhook_admin')) continue;
      const headers: Record<string, string> = Object.fromEntries(Object.entries(c.headers).map(([k, v]) => [k, resolve(v)]));
      let body: Buffer | string | undefined;
      if (c.body && 'json' in c.body) (body = resolve(JSON.stringify(c.body.json))), (headers['content-type'] ??= 'application/json');
      else if (c.body && 'text' in c.body) (body = c.body.text), (headers['content-type'] ??= 'application/json');
      else if (c.body && 'multipart' in c.body) {
        const form = multipart(c.body.multipart.map((p) => ({ name: p.name, filename: p.filename, content_type: p.content_type, bytes: Buffer.from(p.content_base64, 'base64') })));
        (body = form.body), (headers['content-type'] = form.type);
      }
      const res = await raw(baseURL!, c.method, resolve(c.path), headers, body);
      const text = res.body.toString('utf8');
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      const error = data && typeof data === 'object' && !Array.isArray(data) && 'error' in data ? (data as { error: { code: string; issues: unknown } }).error : null;
      // A 405's body is not part of the contract (P-11).
      const got = c.expect.status === 405 ? { status: res.status } : { status: res.status, code: error?.code ?? null, issues: error ? error.issues : null, ...(Array.isArray(data) ? { count: data.length } : {}) };
      const want = c.expect.status === 405 ? { status: 405 } : c.expect;
      if (JSON.stringify(got) !== JSON.stringify(want)) results.push(`${c.name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
    }
    expect(results).toEqual([]);
  });
});
