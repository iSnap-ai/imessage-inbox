import { createHmac, randomUUID } from 'node:crypto';
import type { BrowserContext } from '@playwright/test';
import { expect, test } from '../lib/conformance.ts';
import { operation, padded, problems, raw } from '../lib/contract.ts';

/**
 * Live mode against the fake iSnap (kit/conformance/fake-isnap), which
 * run.mjs starts and passes as ISNAP_BASE_URL. Nothing leaves 127.0.0.1.
 * The server runs with ISNAP_EVENTS=stream, the docs webhook secret and,
 * when CONFORMANCE_PASSWORD is set, APP_PASSWORD.
 */
const FAKE = process.env.FAKE_ISNAP_URL ?? '';
const PASSWORD = process.env.CONFORMANCE_PASSWORD ?? '';
const SECRET = 'whsec_00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const LINE = 'line_FakeLine000000000000000001';

const STREAM = '/v1/webhooks/events/stream';
/** The retry_after run.mjs gives the first lines refresh, in ms. */
const FIRST_PAUSE_MS = 2_000;
/** Clocks round: a wait may look this much shorter in the fake's log. */
const ROUNDING_MS = 50;

type Recorded = { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; body: unknown; at: number; status: number };

async function fake<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${FAKE}${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await res.json()) as T;
}

const requests = () => fake<Recorded[]>('/_fake/requests');
const streamOpens = async () => (await requests()).filter((r) => r.path === STREAM).length;
const openStreams = async () => (await fake<{ streams: number }>('/_fake/state')).streams;
const envelope = (error: unknown) => ({ success: false, data: null, error, trace_id: '0'.repeat(32), request_id: 'req_FakeScripted' });
/** The next read of the line's health gets this answer. */
const answerHealth = (data: Record<string, unknown>) => fake('/_fake/answer', { path: `/v1/lines/${LINE}/health`, status: 200, body: { ...envelope(null), success: true, data: { line_id: LINE, ...data } } });

/**
 * Reopens the event stream and waits for the reconcile that follows (P-58),
 * which reads the lines (forced), the chats, the messages, then attention.
 * Returns where it starts in the fake's log.
 */
async function reconciled(): Promise<number> {
  const from = (await requests()).length;
  await fake('/_fake/reconnect', { retry_after_ms: 0 });
  const done = async () => {
    const log = (await requests()).slice(from);
    let next = 0;
    for (const path of [STREAM, '/v1/lines/my', '/v1/chats', '/v1/messages', '/v1/attention']) {
      const at = log.findIndex((r, i) => i >= next && r.path === path && r.status === 200);
      if (at < 0) return false;
      next = at + 1;
    }
    return true;
  };
  await expect.poll(done, { message: 'the stream reopens and a reconcile follows', timeout: 30_000 }).toBe(true);
  return from;
}
/** The reads of the line's health since a point in the fake's log. */
/** Posts an event to the webhook receiver, signed with the docs secret, unless another signature or time is given. */
function webhook(baseURL: string, event: { event_id: string }, o: { signature?: (good: string) => string; at?: string; bytes?: number; chunked?: boolean } = {}) {
  const body = o.bytes ? padded(JSON.stringify(event), o.bytes) : JSON.stringify(event);
  const ts = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(SECRET.slice('whsec_'.length), 'base64');
  const good = `v1,${createHmac('sha256', key).update(`${event.event_id}.${ts}.${body}`).digest('base64')}`;
  return raw(baseURL, 'POST', '/api/webhooks/isnap', { 'content-type': 'application/json', 'webhook-id': event.event_id, 'webhook-timestamp': o.at ?? ts, 'webhook-signature': o.signature?.(good) ?? good }, body, { chunked: o.chunked });
}
const id = (prefix: string) => `${prefix}_Smoke${randomUUID().replace(/-/g, '').slice(0, 20)}`;
const healthReads = async (from: number) => (await requests()).slice(from).filter((r) => r.path === `/v1/lines/${LINE}/health`).length;

/** A line's protection, as iSnap sends it. */
const NORMAL = { state: 'normal', since: null, reason: null, detail: null, still_sending: 'all' };
const PAUSED = { state: 'paused', since: '2026-12-01T08:00:00.000Z', reason: 'reply_rate_drop', detail: null, still_sending: 'replies_only' };
/** line.protection_changed on the stream, now. */
async function protectionEvent(from: typeof NORMAL | typeof PAUSED, to: typeof NORMAL | typeof PAUSED): Promise<void> {
  const line = await fake<Record<string, unknown>>('/_fake/line', {});
  await fake('/_fake/event', { event_type: 'line.protection_changed', data: { line: { ...line, protection: to }, from: from.state, to: to.state, protection: to, changed_at: new Date().toISOString() } });
}

let cookie = '';

async function signIn(baseURL: string, context: BrowserContext): Promise<void> {
  if (!PASSWORD) return;
  if (!cookie) {
    const a = await raw(baseURL, 'POST', '/api/login', { 'content-type': 'application/json' }, JSON.stringify({ password: PASSWORD }));
    expect(a.status, 'sign in').toBe(200);
    const set = [a.headers['set-cookie'] ?? []].flat().find((c) => c.startsWith('inbox_session='))!;
    cookie = set.split(';')[0]!;
  }
  await context.addCookies([{ name: 'inbox_session', value: cookie.slice('inbox_session='.length), url: baseURL }]);
}

/** Messages in the server's store whose text holds `terms` (POST /api/search reads the store only). */
async function stored(baseURL: string, terms: string): Promise<{ id: string; body: string | null }[]> {
  const a = await raw(baseURL, 'POST', '/api/search', { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, JSON.stringify({ terms }));
  expect(a.status, 'POST /api/search').toBe(200);
  return JSON.parse(a.body.toString('utf8'));
}

/** A GET of the server's own API, signed in. */
async function get(baseURL: string, path: string): Promise<{ status: number; body: unknown }> {
  const a = await raw(baseURL, 'GET', path, cookie ? { cookie } : {});
  return { status: a.status, body: JSON.parse(a.body.toString('utf8')) };
}

type Line = {
  label: string | null;
  byod: boolean;
  health_score: { score: number | null } | null;
  protection: { state: string } | null;
  last_line_event: string | null;
  apple_id_flagged: boolean;
  runtime_capabilities: Record<string, string> | null;
};
/** The fake's line as the server under test serves it, checked against the view schema. */
async function servedLine(baseURL: string): Promise<Line> {
  const a = await get(baseURL, `/api/lines/${LINE}`);
  expect(problems(operation('getLine'), a.status, a.body), 'GET /api/lines/{id}').toEqual([]);
  return a.body as Line;
}
async function saveLabel(baseURL: string, label: string | null): Promise<Line> {
  const a = await raw(baseURL, 'PATCH', `/api/lines/${LINE}`, { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, JSON.stringify({ label }));
  const body = JSON.parse(a.body.toString('utf8'));
  expect(problems(operation('patchLine'), a.status, body), 'PATCH /api/lines/{id}').toEqual([]);
  return body as Line;
}

test.describe('live-smoke', () => {
  test.skip(!FAKE, 'needs the fake iSnap (FAKE_ISNAP_URL): run it through kit/conformance/run.mjs');

  test.beforeEach(async ({ baseURL, context }) => {
    await signIn(baseURL!, context);
    // The server holds the event stream open once it has started.
    await expect.poll(openStreams, { timeout: 30_000 }).toBeGreaterThan(0);
  });

  test('a 429 on the first lines refresh holds back every call and the event stream until it ends', async () => {
    // P-55, read from the log of the server's start: run.mjs refuses the first lines refresh and its two retries.
    const log = await requests();
    const start = log.slice(0, log.findIndex((r) => r.path === STREAM) + 1);
    const refused = start.filter((r) => r.status === 429);
    expect(refused.map((r) => r.path), 'the refused calls').toContain('/v1/lines/my');
    for (const no of refused) {
      const early = start.slice(start.indexOf(no) + 1).filter((r) => r.at < no.at + FIRST_PAUSE_MS - ROUNDING_MS);
      expect(early.map((r) => `${r.method} ${r.path} after ${r.at - no.at} ms`), `sent during a pause of ${FIRST_PAUSE_MS} ms`).toEqual([]);
    }
  });

  test('an inbound message on the stream appears in the UI', async ({ page }) => {
    await page.goto('/inbox');
    await expect(page.locator('[data-connection="live"]')).toBeVisible();
    const text = `Inbound smoke ${randomUUID().slice(0, 8)}`;
    const sent = await fake<{ streamed: number }>('/_fake/inbound', { from: '+12025550111', body: text, contact_name: 'Blake Example' });
    expect(sent.streamed).toBeGreaterThan(0);
    const row = page.getByRole('list', { name: 'Conversation list' }).getByRole('link').filter({ hasText: text });
    await expect(row).toBeVisible();
    await row.click();
    await expect(page.locator('[data-message-id]').filter({ hasText: text })).toBeVisible();
  });

  test('a send from the UI reaches iSnap with an Idempotency-Key and inbox_send_id, and reaches Delivered', async ({ page, baseURL }) => {
    const { chat_id } = await fake<{ chat_id: string }>('/_fake/inbound', { from: '+12025550112', body: 'Ready when you are', contact_name: 'Casey Example' });
    await expect.poll(async () => (await stored(baseURL!, 'Ready when you are')).length).toBeGreaterThan(0);
    await page.goto(`/inbox/${chat_id}`);
    await expect(page.locator('[data-message-id]').first()).toBeVisible();
    const text = `Send smoke ${randomUUID().slice(0, 8)}`;
    await page.getByRole('textbox', { name: /^Message/ }).fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(async () => (await requests()).filter((r) => r.method === 'POST' && r.path === '/v1/messages' && (r.body as { body?: string }).body === text).length).toBe(1);
    const req = (await requests()).find((r) => r.method === 'POST' && r.path === '/v1/messages' && (r.body as { body?: string }).body === text)!;
    const key = req.headers['idempotency-key'];
    expect(key, 'Idempotency-Key').toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect((req.body as { metadata?: unknown }).metadata).toEqual({ inbox_send_id: key });
    expect((req.body as { line_id?: string }).line_id).toBe(LINE);
    expect(req.headers.authorization).toBe(`Bearer isnap_test_${'0'.repeat(64)}`);
    await expect(page.locator('[data-message-id]').filter({ hasText: text })).toBeVisible();
    // The receipt line sits under the newest outbound message.
    await expect(page.locator('[data-receipt]')).toHaveText('Delivered', { timeout: 20_000 });
  });

  test('a chat with the full iSnap health is served as the view schema says', async ({ baseURL }) => {
    const { chat_id } = await fake<{ chat_id: string }>('/_fake/inbound', { from: '+12025550117', body: 'Is this the right number?', contact_name: 'Finley Example' });
    type Chat = { id: string; health: Record<string, unknown> | null };
    const chat = async () => (await get(baseURL!, `/api/chats/${chat_id}`)).body as Chat;
    // The server reads a chat it has not seen from iSnap, with its health (`rule` included).
    await expect.poll(async () => (await chat()).health?.status ?? null, { message: 'the chat and its health are stored' }).toBe('healthy');
    const one = await get(baseURL!, `/api/chats/${chat_id}`);
    expect(problems(operation('getChat'), one.status, one.body), 'GET /api/chats/{id}').toEqual([]);
    const list = await get(baseURL!, '/api/chats');
    expect((list.body as { items: Chat[] }).items.map((c) => c.id)).toContain(chat_id);
    expect(problems(operation('listChats'), list.status, list.body), 'GET /api/chats').toEqual([]);
  });

  test('a search in another alphabet finds the name, and never every chat', async ({ baseURL }) => {
    const { chat_id } = await fake<{ chat_id: string }>('/_fake/inbound', { from: '+12025550118', body: 'Hello there', contact_name: 'Жанна Example' });
    const search = async (terms: string) => {
      const a = await raw(baseURL!, 'POST', '/api/chats', { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, JSON.stringify({ search: terms }));
      expect(a.status, 'POST /api/chats').toBe(200);
      return (JSON.parse(a.body.toString('utf8')).items as { id: string }[]).map((c) => c.id);
    };
    await expect.poll(() => search('Жанна'), { message: 'the name as it is written' }).toEqual([chat_id]);
    expect(await search('李'), 'a name nobody has').toEqual([]);
    expect(await search('(202) 555-0118'), 'a number, its signs left out').toEqual([chat_id]);
  });

  test('a search finds an email by its own text, and %, _ and \\ are ordinary characters', async ({ baseURL }) => {
    const email = 'john_doe-1@example.com';
    const { chat_id } = await fake<{ chat_id: string }>('/_fake/inbound', { from: email, body: 'Hello by mail', contact_name: 'Iris Example' });
    const search = async (terms: string) => {
      const a = await raw(baseURL!, 'POST', '/api/chats', { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, JSON.stringify({ search: terms }));
      expect(a.status, 'POST /api/chats').toBe(200);
      return (JSON.parse(a.body.toString('utf8')).items as { id: string }[]).map((c) => c.id);
    };
    await expect.poll(() => search(email), { message: 'the whole address' }).toEqual([chat_id]);
    for (const terms of ['John_Doe-1@', 'doe-1', 'john_', 'n_d']) expect(await search(terms), terms).toEqual([chat_id]);
    for (const terms of ['%', '_', '\\', 'john%', 'j_hn_doe', 'johnxdoe']) expect(await search(terms), terms).toEqual([]);
  });

  test('opening a thread does not wait out a refusal: what is stored is shown', async ({ baseURL }) => {
    const { chat_id } = await fake<{ chat_id: string }>('/_fake/inbound', { from: '+12025550119', body: 'Stored already', contact_name: 'Gray Example' });
    await expect.poll(async () => (await stored(baseURL!, 'Stored already')).length).toBe(1);
    // A background call would wait the 8 s; a person is waiting here (P-35, P-55).
    await fake('/_fake/answer', { path: '/v1/messages', query: { contact: '+12025550119' }, status: 429, body: envelope({ status: 429, code: 'minute_limit_exceeded', message: 'fake', retry_after: 8 }) });
    const started = Date.now();
    const thread = await get(baseURL!, `/api/chats/${chat_id}/messages`);
    expect(thread.status).toBe(200);
    expect((thread.body as { items: { body: string }[] }).items.map((m) => m.body)).toEqual(['Stored already']);
    expect(Date.now() - started, 'ms to open the thread').toBeLessThan(5_000);
  });

  test('a message typed on the device waits for ours with the same text, and is shown once ours is sent', async ({ baseURL }) => {
    const contact = '+12025550120';
    const { chat_id } = await fake<{ chat_id: string }>('/_fake/inbound', { from: contact, body: 'Are you there?', contact_name: 'Harper Example' });
    await expect.poll(async () => (await stored(baseURL!, 'Are you there?')).length).toBe(1);
    const text = `Typed twice ${randomUUID().slice(0, 8)}`;
    // The device reports a message with the same text, and iSnap knows it: it is not the copy of ours.
    const now = new Date().toISOString();
    const typed = {
      id: id('msg'), line_id: LINE, direction: 'outbound', kind: 'message', to: contact, from: '+12025550100', body: text, channel: 'auto', service: 'iMessage', status: 'sent',
      reply_to_message_id: null, metadata: null, attachments: [], reactions: [], scheduled_for: null, schedule_reason: null, created_at: now, queued_at: null, sent_at: now, delivered_at: null,
      read_at: null, failed_at: null, cancelled_at: null, error_code: null, error_message: null,
    };
    await fake('/_fake/hold', { on: true });
    try {
      const sent = await raw(baseURL!, 'POST', '/api/messages', { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, JSON.stringify({ key: randomUUID(), chat_id, body: text }));
      expect(sent.status, 'POST /api/messages').toBe(202);
      await fake('/_fake/answer', { path: `/v1/messages/${typed.id}`, status: 200, body: { ...envelope(null), success: true, data: typed } });
      const event = { api_version: 'v1', event_id: id('evt'), event_type: 'message.sent', created_at: now, trace_id: '0'.repeat(32), data: { metadata: null, line_metadata: null, message: typed, chat_id, origin: 'device' } };
      expect((await webhook(baseURL!, event)).status).toBe(204);
      await new Promise((r) => setTimeout(r, 700));
      expect(await stored(baseURL!, text), 'only ours while it is queued (P-49)').toHaveLength(1);
      expect((await requests()).filter((r) => r.path === `/v1/messages/${typed.id}`), 'nothing to check yet').toHaveLength(0);
    } finally {
      await fake('/_fake/hold', { on: false });
    }
    await expect.poll(async () => (await stored(baseURL!, text)).length, { message: 'both, once ours is sent' }).toBe(2);
    // Delivered: else every later reconcile of this suite reads it again, out of the budget of P-55.
    const delivered_at = new Date().toISOString();
    await fake('/_fake/event', { event_type: 'message.delivered', data: { message: { ...typed, status: 'delivered', delivered_at }, chat_id } });
  });

  test('after reconnect_required the server reopens the stream and backfills what it missed', async ({ baseURL }) => {
    const opens = await streamOpens();
    const closed = await fake<{ closed: number }>('/_fake/reconnect', { retry_after_ms: 3_000 });
    expect(closed.closed).toBeGreaterThan(0);
    const text = `Backfill smoke ${randomUUID().slice(0, 8)}`;
    const sent = await fake<{ streamed: number }>('/_fake/inbound', { from: '+12025550114', body: text, contact_name: 'Drew Example' });
    expect(sent.streamed, 'the event went out while no stream was open').toBe(0);
    await expect.poll(streamOpens, { timeout: 30_000 }).toBeGreaterThan(opens);
    await expect.poll(async () => (await stored(baseURL!, text)).length, { timeout: 30_000 }).toBe(1);
  });

  test('a label is saved and removed without touching the score, the protection or the other metadata', async ({ baseURL }) => {
    // Another program's keys: names ending in _at, dates in forms of their own (P-62).
    const others = { crm_synced_at: '2026-03-04T09:30:00+01:00', renewed_at: '2026-03-04' };
    // `added_later`: iSnap can add a field to any object, and servedLine refuses one the view does not have (P-6).
    const added_later = 'not in the contract';
    await fake('/_fake/line', {
      metadata: others,
      pending_variant: { inbound_only: true, effective_at: '2027-01-02T10:00:00.000Z', added_later },
      added_later,
      protection: PAUSED,
      health_score: { score: 34, band: 'medium', version: 1, computed_at: '2026-12-01T09:05:00.000Z', top_factors: [{ id: 'reply_rate_drop', label: 'Fewer replies', contribution: 22.5 }] },
    });
    await reconciled();
    // The next list has no protection: the state of the earlier one stays (P-38).
    await fake('/_fake/line', { protection: null });
    await reconciled();
    const known = { protection: { state: 'paused' }, health_score: { score: 34 } };
    await expect.poll(() => servedLine(baseURL!)).toMatchObject({ label: null, ...known });

    expect(await saveLabel(baseURL!, 'Front desk')).toMatchObject({ label: 'Front desk', ...known });
    expect((await fake<{ metadata: unknown }>('/_fake/line', {})).metadata, 'the metadata on iSnap').toEqual({ ...others, inbox_label: 'Front desk' });
    expect(await servedLine(baseURL!)).toMatchObject({ label: 'Front desk', ...known });

    expect(await saveLabel(baseURL!, null)).toMatchObject({ label: null, ...known });
    expect((await fake<{ metadata: unknown }>('/_fake/line', {})).metadata, 'the label is gone from iSnap').toEqual(others);
    expect(await servedLine(baseURL!)).toMatchObject({ label: null, ...known });
  });

  test('a paused or offline line whose end was missed recovers at the next lines refresh', async ({ baseURL }) => {
    await fake('/_fake/line', { protection: NORMAL, pending_variant: null });
    expect(await healthReads(await reconciled()), 'a healthy rented line costs no health read').toBe(0);
    await protectionEvent(NORMAL, PAUSED);
    await fake('/_fake/event', { event_type: 'line.offline', data: { line_id: LINE } });
    await expect.poll(() => servedLine(baseURL!)).toMatchObject({ protection: { state: 'paused' }, last_line_event: 'line.offline' });

    // No event says it is over. The list says normal; the health read is refused (403), which proves nothing.
    const refused = await reconciled();
    await expect.poll(() => healthReads(refused), { message: 'the health of a line in trouble is read' }).toBe(1);
    await expect.poll(() => servedLine(baseURL!)).toMatchObject({ protection: { state: 'normal' }, last_line_event: 'line.offline' });

    await answerHealth({ byod: false, state: 'active' });
    const read = await reconciled();
    await expect.poll(() => servedLine(baseURL!)).toMatchObject({ last_line_event: null });
    expect(await healthReads(read), 'one health read per refresh').toBe(1);

    // An event after the refresh wins over it.
    await protectionEvent(NORMAL, PAUSED);
    await expect.poll(() => servedLine(baseURL!)).toMatchObject({ protection: { state: 'paused' } });
    await protectionEvent(PAUSED, NORMAL);
    await expect.poll(() => servedLine(baseURL!)).toMatchObject({ protection: { state: 'normal' } });
  });

  test('a health read of a BYOD line replaces its state, its Apple ID flag and its device features', async ({ baseURL }) => {
    // No event says that the flag was cleared, and line.connected can be missed: the next health read says both (P-38).
    const health = {
      byod: true, last_heartbeat_at: '2026-12-01T09:59:30.000Z', daily_quota_remaining: 40, last_error: null, last_offline_at: null, bridge_version: '3.2.1', device_state: 'online',
      storage_free_bytes: 52428800, warnings: null,
    };
    await fake('/_fake/line', { byod: true, billing_tier: 'byod_imessage' });
    try {
      await answerHealth({ ...health, state: 'degraded', apple_id_flagged: true, runtime_capabilities: { send_text: 'degraded' } });
      await reconciled();
      await expect.poll(() => servedLine(baseURL!)).toMatchObject({ byod: true, last_line_event: 'line.degraded', apple_id_flagged: true, runtime_capabilities: { send_text: 'degraded' } });
      await fake('/_fake/event', { event_type: 'line.apple_id_flagged', data: { line_id: LINE } });
      await expect.poll(() => servedLine(baseURL!)).toMatchObject({ last_line_event: 'line.apple_id_flagged' });

      await answerHealth({ ...health, state: 'active', apple_id_flagged: false, runtime_capabilities: null });
      await reconciled();
      await expect.poll(() => servedLine(baseURL!)).toMatchObject({ last_line_event: null, apple_id_flagged: false, runtime_capabilities: null });
    } finally {
      await fake('/_fake/line', { byod: false, billing_tier: 'rental_iphone' });
    }
  });

  test('a 429 on the stream whose error is text or a list backs off, and the stream opens again', async () => {
    const opens = await streamOpens();
    for (const error of ['Too many streams', [{ code: 'event_stream_limit_exceeded' }]]) await fake('/_fake/answer', { path: STREAM, status: 429, body: envelope(error) });
    await fake('/_fake/reconnect', { retry_after_ms: 0 });
    await expect.poll(streamOpens, { message: 'two refused opens, then a good one', timeout: 30_000 }).toBeGreaterThanOrEqual(opens + 3);
    await expect.poll(openStreams).toBeGreaterThan(0);
    const tries = (await requests()).filter((r) => r.path === STREAM).slice(opens);
    expect(tries.slice(0, 3).map((r) => r.status)).toEqual([429, 429, 200]);
  });

  test('a 429 on any call leaves an open stream open, and holds back the next open until it ends', async ({ baseURL }) => {
    const pause = 6; // seconds: over the 5 s an interactive call waits, so it fails at once
    const opens = await streamOpens();
    await fake('/_fake/answer', { path: `/v1/lines/${LINE}/quota`, status: 429, body: envelope({ status: 429, code: 'rate_limit_exceeded', message: 'fake', retry_after: pause }) });
    const refused = await get(baseURL!, `/api/lines/${LINE}/quota`);
    expect(refused.status).toBe(429);
    const { at } = (await requests()).findLast((r) => r.status === 429)!;
    await new Promise((r) => setTimeout(r, 1_000));
    expect([await openStreams(), await streamOpens()], 'the open stream stays open').toEqual([1, opens]);
    const connection = async () => ((await get(baseURL!, '/api/status')).body as { connection: { state: string } }).connection.state;
    await expect.poll(connection, { message: 'the connection status says how events arrive, not that a call was refused (P-31)' }).toBe('live');

    await fake('/_fake/reconnect', { retry_after_ms: 0 });
    await expect.poll(streamOpens, { timeout: 30_000 }).toBeGreaterThan(opens);
    const next = (await requests()).filter((r) => r.path === STREAM)[opens]!;
    expect(next.at - at, 'ms from the 429 to the next stream open').toBeGreaterThanOrEqual(pause * 1_000 - ROUNDING_MS);
    await expect.poll(openStreams).toBeGreaterThan(0);
  });

  test('a signed webhook gets 204, a duplicate is stored once, a bad signature gets 400 (never 410)', async ({ baseURL }) => {
    const { chat_id } = await fake<{ chat_id: string }>('/_fake/inbound', { from: '+12025550116', body: 'Hi there', contact_name: 'Emery Example' });
    const text = `Webhook smoke ${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const event = {
      api_version: 'v1',
      event_id: id('evt'),
      event_type: 'message.received',
      created_at: now,
      trace_id: '0'.repeat(32),
      data: {
        metadata: null,
        line_metadata: null,
        message: {
          id: id('msg'), line_id: LINE, direction: 'inbound', kind: 'message', to: '+12025550100', from: '+12025550116', body: text,
          channel: 'auto', service: 'iMessage', status: 'delivered', reply_to_message_id: null, metadata: null, attachments: [], reactions: [], scheduled_for: null, schedule_reason: null,
          created_at: now, queued_at: null, sent_at: null, delivered_at: now, read_at: null, failed_at: null, cancelled_at: null, error_code: null, error_message: null,
        },
        chat_id,
        contact_name: 'Emery Example',
        received_at: now,
      },
    };
    const first = await webhook(baseURL!, event);
    expect(first.status).toBe(204);
    expect(first.body.length).toBe(0);
    const again = await webhook(baseURL!, event);
    expect(again.status, 'a redelivery is acknowledged').toBe(204);
    await expect.poll(async () => (await stored(baseURL!, text)).length, { timeout: 15_000 }).toBe(1);
    await new Promise((r) => setTimeout(r, 1_500));
    expect(await stored(baseURL!, text), 'the duplicate is stored once').toHaveLength(1);

    for (const [name, o] of [
      ['a wrong signature', { signature: () => `v1,${Buffer.alloc(32, 1).toString('base64')}` }],
      ['a timestamp 10 minutes old', { at: String(Math.floor(Date.now() / 1000) - 600) }],
      ['no v1 entry', { signature: (good: string) => good.replace('v1,', 'v2,') }],
    ] as const) {
      const bad = await webhook(baseURL!, event, o);
      expect(bad.status, name).toBe(400);
      expect(bad.body.length, `${name}: empty body`).toBe(0);
    }
  });

  test('a webhook has at most 5,000,000 bytes, also one that states no length', async ({ baseURL }) => {
    for (const chunked of [false, true]) {
      const where = chunked ? 'no length stated' : 'length stated';
      const event = { api_version: 'v1', event_id: id('evt'), event_type: 'webhook.test', created_at: new Date().toISOString(), trace_id: '0'.repeat(32), data: {} };
      const fits = await webhook(baseURL!, event, { bytes: 5_000_000, chunked });
      expect(fits.status, `the limit itself, ${where}`).toBe(204);
      const over = await webhook(baseURL!, { ...event, event_id: id('evt') }, { bytes: 5_000_001, chunked });
      expect([over.status, over.body.length], `one byte more, ${where}: 400 and an empty body`).toEqual([400, 0]);
    }
  });
});
