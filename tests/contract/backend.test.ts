import { describe, expect, it } from 'vitest';
import { IsnapBackend } from '@/lib/backend/isnap/backend';
import { DemoBackend } from '@/lib/backend/demo/backend';
import type { InboxBackend } from '@/lib/backend/types';
import { fail, fakeIsnap, fakeMessage, ok } from '@/kit/conformance/fake-isnap';

const env = { apiKey: 'isnap_test_' + 'a'.repeat(64), baseUrl: 'http://localhost:9', events: 'stream' as const, feedPollSeconds: 300, lineIds: [] };

function live(handlers: Parameters<typeof fakeIsnap>[0], opts: { deadlineMs?: number; timeoutMs?: number } = {}) {
  const fake = fakeIsnap(handlers);
  const backend = new IsnapBackend(env, { fetch: fake.fetch, ...opts });
  return { backend, requests: fake.requests };
}

/** Behaviour both implementations must share. */
function sharedSuite(name: string, make: () => Promise<{ backend: InboxBackend; lineId: string; to: string }>) {
  describe(`${name}: shared contract`, () => {
    it('getMessage maps 404 to null', async () => {
      const { backend } = await make();
      expect(await backend.getMessage('msg_Missing00000000000000000001')).toBeNull();
    });

    it('getChat maps 404 to null', async () => {
      const { backend } = await make();
      expect(await backend.getChat('chat_Missing0000000000000000001')).toBeNull();
    });

    it('listLines returns lines with iSnap ids', async () => {
      const { backend } = await make();
      const lines = await backend.listLines();
      expect(lines.length).toBeGreaterThan(0);
      for (const l of lines) expect(l.id).toMatch(/^line_/);
    });

    it('send resolves with a queued or scheduled message', async () => {
      const { backend, lineId, to } = await make();
      const m = await backend.send({ line_id: lineId, to, body: 'Contract test' }, 'key-1', { inbox_send_id: 'key-1' });
      expect(['queued', 'scheduled']).toContain(m.status);
      expect(m.id).toMatch(/^msg_/);
    });

    it('a repeat with the same key and body returns the same message', async () => {
      const { backend, lineId, to } = await make();
      const a = await backend.send({ line_id: lineId, to, body: 'Same' }, 'key-1', { inbox_send_id: 'key-1' });
      const b = await backend.send({ line_id: lineId, to, body: 'Same' }, 'key-1', { inbox_send_id: 'key-1' });
      expect(b.id).toBe(a.id);
    });
  });
}

sharedSuite('DemoBackend', async () => {
  const backend = new DemoBackend({ seed: 1, speed: 1000, autoplay: false, failRate: 0 });
  const [line] = await backend.listLines();
  return { backend, lineId: line!.id, to: '+12025550110' };
});

sharedSuite('IsnapBackend', async () => {
  const { backend } = live([
    (r) => (r.path === '/v1/lines/my' ? ok({ lines: [{ id: 'line_FakeLine000000000000000001', phone_number: '+12025550100', billing_tier: 'rental_iphone', byod: false, inbound_only: false, status: 'active', metadata: null, test_line: false, shared: false, created_at: '2026-01-01T00:00:00Z' }] }) : undefined),
    (r) => (r.method === 'POST' && r.path === '/v1/messages' ? ok(fakeMessage(), 202) : undefined),
  ]);
  return { backend, lineId: 'line_FakeLine000000000000000001', to: '+12025550110' };
});

describe('IsnapBackend: requests', () => {
  it('pages messages by hand with the same filters, contact and order', async () => {
    const { backend, requests } = live([(r) => (r.path === '/v1/messages' ? ok({ items: [fakeMessage()], has_more: true, next_cursor: 'c2' }) : undefined)]);
    const page = await backend.listMessages({ line_id: 'line_X', contact: '+12025550110', order: 'desc', limit: 50, cursor: 'c1' });
    expect(page.next_cursor).toBe('c2');
    expect(requests[0]).toMatchObject({ method: 'GET', path: '/v1/messages', query: { line_id: 'line_X', contact: '+12025550110', order: 'desc', limit: '50', cursor: 'c1' } });
    expect(requests[0]!.query.kind).toBeUndefined(); // no kind filter: voice notes stay
  });

  it('a read of messages that a person waits for has the interactive limits; any other is a background one (P-55)', async () => {
    const refused = () => fail(429, 'minute_limit_exceeded', { retry_after: 7 });
    const q = { line_id: 'line_X', contact: '+12025550110' };
    const opened = live([refused]);
    const started = Date.now();
    await expect(opened.backend.listMessages(q, { interactive: true })).rejects.toMatchObject({ code: 'minute_limit_exceeded', retryAfter: 7 });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(opened.requests).toHaveLength(1);

    const background = live([refused]);
    const outcome = await Promise.race([background.backend.listMessages(q).catch(() => 'failed'), new Promise((r) => setTimeout(() => r('still waiting'), 500))]);
    expect(outcome).toBe('still waiting');
  });

  it('a read of messages for an opened thread ends at the interactive deadline when iSnap never answers', async () => {
    const { backend } = live([(_r, init) => new Promise((_ok, ko) => init?.signal?.addEventListener('abort', () => ko(new DOMException('aborted', 'AbortError'))))], { deadlineMs: 300, timeoutMs: 200 });
    const started = Date.now();
    await expect(backend.listMessages({ line_id: 'line_X' }, { interactive: true })).rejects.toMatchObject({ kind: 'connection' });
    expect(Date.now() - started).toBeLessThan(2_500);
  });

  it('lists chats with the health filter and sort for "Leaving next"', async () => {
    const { backend, requests } = live([
      (r) => (r.path === '/v1/chats' ? ok({ items: [], has_more: false, next_cursor: null }) : undefined),
      (r) => (r.path === '/v1/messages' ? ok({ items: [], has_more: false, next_cursor: null }) : undefined),
    ]);
    await backend.listChats({ health: 'at_risk,critical,opted_out', limit: 100 });
    await backend.listMessages({ line_id: 'line_X', sort: 'scheduled_for', order: 'asc' });
    expect(requests[0]!.query).toMatchObject({ health: 'at_risk,critical,opted_out', limit: '100' });
    expect(requests[1]!.query).toMatchObject({ sort: 'scheduled_for', order: 'asc' });
  });

  it('sends with the draft key as Idempotency-Key and only ids in metadata', async () => {
    const { backend, requests } = live([() => ok(fakeMessage(), 202)]);
    await backend.send({ line_id: 'line_X', to: '+12025550110', body: 'Hi' }, 'draft-key-123', { inbox_send_id: 'draft-key-123' });
    expect(requests[0]!.headers['idempotency-key']).toBe('draft-key-123');
    expect(requests[0]!.body).toMatchObject({ line_id: 'line_X', to: '+12025550110', body: 'Hi', metadata: { inbox_send_id: 'draft-key-123' } });
  });

  it('sends a new key with each reaction', async () => {
    const { backend, requests } = live([() => ok({ id: 'rxn_1', parent_message_id: 'msg_1', type: 'love', direction: 'outbound', status: 'pending', created_at: '2026-12-01T10:00:00Z' }, 202)]);
    await backend.addReaction('msg_1', 'love', 'reaction-key-1');
    expect(requests[0]).toMatchObject({ method: 'POST', path: '/v1/messages/msg_1/reactions', body: { type: 'love' } });
    expect(requests[0]!.headers['idempotency-key']).toBe('reaction-key-1');
  });

  it('retries a 500 at most twice on ordinary calls', async () => {
    const { backend, requests } = live([() => fail(500, 'internal_error')]);
    await expect(backend.send({ line_id: 'line_X', to: '+12025550110', body: 'Hi' }, 'k', {})).rejects.toMatchObject({ code: 'internal_error' });
    expect(requests).toHaveLength(3);
    expect(new Set(requests.map((r) => r.headers['idempotency-key']))).toEqual(new Set(['k'])); // the same key on every attempt
  });

  it('uses maxRetries 0 on shareContactCard and webhooks.replay', async () => {
    const card = live([() => fail(500, 'internal_error')]);
    await expect(card.backend.shareContactCard('chat_1', { first_name: 'Avery', phone_numbers: ['+12025550110'] }, 'card-key')).rejects.toMatchObject({ code: 'internal_error' });
    expect(card.requests).toHaveLength(1);
    expect(card.requests[0]!.headers['idempotency-key']).toBe('card-key');
    const replay = live([() => fail(503, 'service_unavailable')]);
    await expect(replay.backend.webhooks.replay('wh_1', 'dlv_1')).rejects.toMatchObject({ status: 503 });
    expect(replay.requests).toHaveLength(1);
    expect(replay.requests[0]!.path).toBe('/v1/webhooks/wh_1/deliveries/dlv_1/replay');
  });

  it('throws a 429 with a long retry_after at once (maxRetryDelayMs 5 000), keeping retryAfter', async () => {
    const { backend, requests } = live([() => fail(429, 'minute_limit_exceeded', { retry_after: 60 })]);
    const started = Date.now();
    await expect(backend.send({ line_id: 'line_X', to: '+12025550110', body: 'Hi' }, 'k', {})).rejects.toMatchObject({ code: 'minute_limit_exceeded', retryAfter: 60, status: 429 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(requests).toHaveLength(1);
  });

  it('ends a call whose server never answers within the overall deadline', async () => {
    const hang = (_r: unknown, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    const { backend } = live([hang], { deadlineMs: 300, timeoutMs: 100 });
    const started = Date.now();
    await expect(backend.send({ line_id: 'line_X', to: '+12025550110', body: 'Hi' }, 'k', {})).rejects.toMatchObject({ kind: 'connection' });
    expect(Date.now() - started).toBeLessThan(2500);
  });

  it('reads line health in both shapes', async () => {
    const notExposed = live([() => fail(403, 'rental_health_not_exposed')]);
    expect(await notExposed.backend.lineHealth('line_X')).toEqual({ kind: 'not_exposed' });
    const rental = live([() => ok({ line_id: 'line_X', byod: false, state: 'active' })]);
    expect(await rental.backend.lineHealth('line_X')).toEqual({ kind: 'rental', state: 'active' });
  });

  it('warnings null is not measured: it stays null, and [] stays no warning', async () => {
    const health = { line_id: 'line_1', byod: true, state: 'offline', last_heartbeat_at: null, daily_quota_remaining: 0, apple_id_flagged: false, last_error: null, last_offline_at: null, bridge_version: null, runtime_capabilities: null, device_state: null, storage_free_bytes: null };
    for (const warnings of [null, [], ['messages_spam_filter_on']]) {
      const { backend } = live([() => ok({ ...health, warnings })]);
      expect(await backend.lineHealth('line_1')).toMatchObject({ kind: 'byod', warnings, runtime_capabilities: null });
    }
  });

  it('a subscription with no events list is served with an empty one', async () => {
    const hook = { id: 'wh_1', url: 'https://hooks.example.com/isnap', line_ids: null, active: true, failure_count: 0, last_success_at: null, last_failure_at: null };
    const { backend } = live([() => ok({ webhooks: [{ ...hook, events: null }, hook, { ...hook, events: ['*'] }] })]);
    expect((await backend.webhooks.list()).map((w) => w.events)).toEqual([[], [], ['*']]);
  });

  it('a queue page gives a cursor only when there is more', async () => {
    const summary = { total_queued: 0, total_scheduled: 0, total_delivered_to_device: 0, next_scheduled_at: null, last_scheduled_at: null, timezone: null, waiting_by_reason: [] };
    const page = async (has_more: boolean) => (await live([() => ok({ line_id: 'line_1', summary, items: [], has_more, next_cursor: 'c2' })]).backend.lineQueue('line_1', {})).next_cursor;
    expect([await page(true), await page(false)]).toEqual(['c2', null]);
  });

  it.each<[string, (b: IsnapBackend) => Promise<unknown>, Record<string, unknown>]>([
    ['listLines', (b) => b.listLines(), { lines: null }],
    ['attention', (b) => b.attention(), { entries: null }],
    ['listChats', (b) => b.listChats({}), { items: null, has_more: false, next_cursor: null }],
    ['listMessages', (b) => b.listMessages({ line_id: 'line_1' }), { items: null, has_more: false, next_cursor: null }],
    ['participants', (b) => b.participants('chat_1'), { items: null }],
    ['lineQueue', (b) => b.lineQueue('line_1', {}), { summary: {}, items: null, has_more: false, next_cursor: null }],
    ['lineScoreHistory', (b) => b.lineScoreHistory('line_1'), { items: null }],
    ['lineReport', (b) => b.lineReport('line_1'), { score: null, band: 'unknown', summary: '', items: null }],
    ['webhooks.list', (b) => b.webhooks.list(), { webhooks: null }],
    ['webhooks.deliveries', (b) => b.webhooks.deliveries('wh_1'), { items: null, has_more: false, next_cursor: null }],
  ])('%s: a required list that is null or missing is invalid_response, never an empty list', async (_name, read, data) => {
    const missing = Object.fromEntries(Object.entries(data).filter(([k, v]) => v !== null || !['lines', 'entries', 'items', 'webhooks'].includes(k)));
    for (const answer of [data, missing, null]) {
      const { backend } = live([() => ok(answer)]);
      await expect(read(backend)).rejects.toMatchObject({ name: 'BackendError', status: 200, code: 'invalid_response', kind: 'api' });
    }
  });

  it('checkKey says invalid_response when the lines are missing', async () => {
    const { backend } = live([() => ok({})]);
    expect(await backend.checkKey()).toMatchObject({ ok: false, code: 'invalid_response' });
  });

  it('calls /v1/attention and /participants through request()', async () => {
    const { backend, requests } = live([
      (r) => (r.path === '/v1/attention' ? ok({ entries: [{ line_id: 'line_X', phone_number: null, ownership: 'byod', since: null, reasons: ['offline'], detail_withheld: true }] }) : undefined),
      (r) => (r.path.endsWith('/participants') ? ok({ items: [{ handle: '+12025550113', joined_at: '2026-11-01T00:00:00Z' }] }) : undefined),
    ]);
    expect((await backend.attention())[0]!.detail_withheld).toBe(true);
    expect(await backend.participants('chat_G', '2026-12-01T00:00:00Z')).toHaveLength(1);
    expect(requests[1]).toMatchObject({ path: '/v1/chats/chat_G/participants', query: { at: '2026-12-01T00:00:00Z' } });
  });

  it('never returns the upload or download URL', async () => {
    const { backend } = live([
      (r) => (r.method === 'POST' && r.path === '/v1/attachments' ? ok({ id: 'att_1', upload_url: 'http://localhost:9/upload-secret', upload_expires_at: '2026-12-01T10:15:00Z', required_headers: { 'content-type': 'image/png' }, status: 'pending', warnings: [] }, 201) : undefined),
      (r) => (r.method === 'PUT' && r.path === '/upload-secret' ? new Response(null, { status: 200 }) : undefined),
      (r) => (r.path === '/v1/attachments/att_1' ? ok({ id: 'att_1', filename: 'a.png', content_type: 'image/png', size_bytes: 3, status: 'ready', download_url: 'http://localhost:9/download-secret', download_expires_at: null, duration_ms: null, created_at: '', uploaded_at: null, expires_at: '2026-12-04T10:00:00Z', warnings: [] }) : undefined),
    ]);
    const up = await backend.upload({ filename: 'a.png', contentType: 'image/png' }, new Uint8Array([1, 2, 3]), 'upload-key');
    expect(JSON.stringify(up)).not.toContain('secret');
    expect(JSON.stringify(await backend.getAttachment('att_1'))).not.toContain('secret');
  });
});

/** P-6: in live mode a view is built from its named fields. iSnap can add a field to any object at any time. */
describe('IsnapBackend: a field iSnap adds later never reaches a view', () => {
  const LATER = 'added_later';
  /** The object and every object inside it, each with one field more. */
  const grown = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(grown) : v && typeof v === 'object' ? { ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, grown(x)])), [LATER]: { nested: true } } : v;
  const cases: [string, (b: IsnapBackend) => Promise<unknown>, unknown][] = [
    ['attention', (b) => b.attention(), { entries: [{ line_id: 'line_1', phone_number: null, ownership: 'byod', since: null, reasons: ['offline'], detail_withheld: true }] }],
    ['participants', (b) => b.participants('chat_1'), { items: [{ handle: '+12025550113', joined_at: '2026-11-01T00:00:00.000Z' }] }],
    ['lineConfig', (b) => b.lineConfig('line_1'), { config: { quota_overflow_behavior: 'queue', timezone: 'UTC', default_use_typing_indicator: false, reply_window_hours: 24, activity_curve: [{ hour: 9, weight: 1 }] } }],
    ['lineHealth', (b) => b.lineHealth('line_1'), { line_id: 'line_1', byod: true, state: 'active', last_heartbeat_at: null, daily_quota_remaining: 1, apple_id_flagged: false, last_error: null, last_offline_at: null, bridge_version: null, runtime_capabilities: null, device_state: null, storage_free_bytes: null, warnings: null }],
    ['lineQuota', (b) => b.lineQuota('line_1'), { line_id: 'line_1', buckets_warning: {}, priority: { limit: 1, used: 0, remaining: 1 }, cold_contacts: { limit: 1, used: 0, remaining: 1 }, warming: { stage: 'warm', active_days: 1, active_days_until_warm: null } }],
    ['lineQueue', (b) => b.lineQueue('line_1', {}), { summary: { total_queued: 1, waiting_by_reason: [{ reason: 'quiet_hours', count: 1, next_at: null }] }, items: [{ id: 'msg_1', to: '+12025550110', body: 'Hi', status: 'queued' }], has_more: false, next_cursor: null }],
    ['lineReport', (b) => b.lineReport('line_1'), { score: 1, band: 'low', summary: 'Fine.', items: [{ factor_id: 'x', explanation: 'y', action: 'z' }] }],
    ['lineScoreHistory', (b) => b.lineScoreHistory('line_1'), { items: [{ hour: '2026-12-01T09:00:00.000Z', score: 1, band: 'low' }] }],
    ['lookup', (b) => b.lookup('+12025550150'), { handle: '+12025550150', imessage: true, pending: false, retry_after: null }],
    ['getAttachment', (b) => b.getAttachment('att_1'), { id: 'att_1', status: 'ready', filename: 'a.png', content_type: 'image/png', size_bytes: 1, expires_at: null, uploaded_at: null, warnings: [] }],
    ['webhooks.list', (b) => b.webhooks.list(), { webhooks: [{ id: 'wh_1', url: 'https://hooks.example.com/isnap', events: ['*'], active: true }] }],
    ['webhooks.deliveries', (b) => b.webhooks.deliveries('wh_1'), { items: [{ id: 'whd_1', event_type: 'message.sent', status: 'success' }], has_more: false, next_cursor: null }],
    ['fleet', (b) => b.fleet(), { summary: { median: 1, lowest_tenth: 1, back_per_100: 1, rated: 1, one_way: 0 } }],
    ['getLine', (b) => b.getLine('line_1'), { id: 'line_1', phone_number: '+12025550100', pending_variant: { inbound_only: true, effective_at: '2027-01-02T10:00:00.000Z' }, health_score: { score: 1, band: 'low', top_factors: [{ id: 'x', label: 'X', contribution: 1 }] } }],
  ];
  it.each(cases)('%s', async (_name, read, data) => {
    const { backend } = live([() => ok(grown(data))]);
    expect(JSON.stringify(await read(backend))).not.toContain(LATER);
  });

  it('apiStatus', async () => {
    const { backend } = live([(r) => (r.path === '/v1/version' ? ok({ version: '1', [LATER]: 1 }) : new Response(JSON.stringify({ status: 'ok', [LATER]: 1 }), { status: 200 }))]);
    expect(await backend.apiStatus()).toEqual({ status: 'ok', version: '1' });
  });
});
