import { createHmac, randomUUID } from 'node:crypto';
import type { BrowserContext } from '@playwright/test';
import { expect, test } from '../lib/conformance.ts';
import { operation, problems, raw } from '../lib/contract.ts';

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

type Recorded = { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; body: unknown };

async function fake<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${FAKE}${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await res.json()) as T;
}

const streamOpens = async () => (await fake<Recorded[]>('/_fake/requests')).filter((r) => r.path === '/v1/webhooks/events/stream').length;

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

test.describe('live-smoke', () => {
  test.skip(!FAKE, 'needs the fake iSnap (FAKE_ISNAP_URL): run it through kit/conformance/run.mjs');

  test.beforeEach(async ({ baseURL, context }) => {
    await signIn(baseURL!, context);
    // The server holds the event stream open once it has started.
    await expect.poll(async () => (await fake<{ streams: number }>('/_fake/state')).streams, { timeout: 30_000 }).toBeGreaterThan(0);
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
    await expect.poll(async () => (await fake<Recorded[]>('/_fake/requests')).filter((r) => r.method === 'POST' && r.path === '/v1/messages' && (r.body as { body?: string }).body === text).length).toBe(1);
    const req = (await fake<Recorded[]>('/_fake/requests')).find((r) => r.method === 'POST' && r.path === '/v1/messages' && (r.body as { body?: string }).body === text)!;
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

  test('a signed webhook gets 204, a duplicate is stored once, a bad signature gets 400 (never 410)', async ({ baseURL }) => {
    const { chat_id } = await fake<{ chat_id: string }>('/_fake/inbound', { from: '+12025550116', body: 'Hi there', contact_name: 'Emery Example' });
    const text = `Webhook smoke ${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const event = {
      api_version: 'v1',
      event_id: `evt_Smoke${randomUUID().replace(/-/g, '').slice(0, 20)}`,
      event_type: 'message.received',
      created_at: now,
      trace_id: '0'.repeat(32),
      data: {
        metadata: null,
        line_metadata: null,
        message: {
          id: `msg_Smoke${randomUUID().replace(/-/g, '').slice(0, 20)}`, line_id: LINE, direction: 'inbound', kind: 'message', to: '+12025550100', from: '+12025550116', body: text,
          channel: 'auto', service: 'iMessage', status: 'delivered', reply_to_message_id: null, metadata: null, attachments: [], reactions: [], scheduled_for: null, schedule_reason: null,
          created_at: now, queued_at: null, sent_at: null, delivered_at: now, read_at: null, failed_at: null, cancelled_at: null, error_code: null, error_message: null,
        },
        chat_id,
        contact_name: 'Emery Example',
        received_at: now,
      },
    };
    const body = JSON.stringify(event);
    const ts = String(Math.floor(Date.now() / 1000));
    const key = Buffer.from(SECRET.slice('whsec_'.length), 'base64');
    const signature = `v1,${createHmac('sha256', key).update(`${event.event_id}.${ts}.${body}`).digest('base64')}`;
    const post = (sig: string, at = ts) => raw(baseURL!, 'POST', '/api/webhooks/isnap', { 'content-type': 'application/json', 'webhook-id': event.event_id, 'webhook-timestamp': at, 'webhook-signature': sig }, body);

    const first = await post(signature);
    expect(first.status).toBe(204);
    expect(first.body.length).toBe(0);
    const again = await post(signature);
    expect(again.status, 'a redelivery is acknowledged').toBe(204);
    await expect.poll(async () => (await stored(baseURL!, text)).length, { timeout: 15_000 }).toBe(1);
    await new Promise((r) => setTimeout(r, 1_500));
    expect(await stored(baseURL!, text), 'the duplicate is stored once').toHaveLength(1);

    for (const [name, sig, at] of [
      ['a wrong signature', `v1,${Buffer.alloc(32, 1).toString('base64')}`, ts],
      ['a timestamp 10 minutes old', signature, String(Number(ts) - 600)],
      ['no v1 entry', signature.replace('v1,', 'v2,'), ts],
    ] as const) {
      const bad = await post(sig, at);
      expect(bad.status, name).toBe(400);
      expect(bad.body.length, `${name}: empty body`).toBe(0);
    }
  });
});
