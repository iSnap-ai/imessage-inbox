/**
 * A fake iSnap API, made-up data only, on 127.0.0.1. Two uses:
 *
 * 1. `fakeIsnap(handlers)`: an in-process `fetch` that answers from the given
 *    handlers (the reference's contract tests pass it to the SDK).
 * 2. `startFakeIsnap()`: an HTTP server with one line, its chats and messages,
 *    the event stream, and control routes for the live-smoke tests:
 *    - `POST /_fake/inbound` `{from?, body?, contact_name?}`: a contact writes;
 *      the `message.received` event goes to every open stream.
 *    - `POST /_fake/reconnect` `{retry_after_ms?}`: every open stream gets
 *      `reconnect_required` and is closed.
 *    - `POST /_fake/line` `{...fields}`: sets fields of the line, as the next
 *      line list gives them (no event is sent); answers the line.
 *    - `POST /_fake/event` `{event_type, data}`: the event goes to every open
 *      stream.
 *    - `POST /_fake/answer` `{path, status, body, method?, query?}`: the next
 *      request for that path (with those query values, when given) gets this
 *      answer, once. Several wait their turn. The event stream's path works too.
 *    - `POST /_fake/hold` `{on}`: while on, a send stays `queued`; off lets
 *      the ones that wait go, `message.sent` and `message.delivered` included.
 *    - `GET /_fake/requests`: every request received, oldest first, with the
 *      time it came (`at`, Unix ms) and the `status` it got.
 *    - `GET /_fake/state`: `{streams}`, the number of open streams.
 *    Run on its own: `node kit/conformance/fake-isnap/index.ts [port]`.
 *
 * Plain Node 24 (type stripping), no build step and no dependency.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';

export interface Recorded {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  /** Set by the HTTP server: when the request came (Unix ms), and the status it got. */
  at?: number;
  status?: number;
}

export type Handler = (r: Recorded, init?: RequestInit) => Response | undefined | Promise<Response | undefined>;

const envelope = (success: boolean, data: unknown, error: unknown) =>
  JSON.stringify({ success, data, error, trace_id: 'trace_fake', request_id: 'req_fake' });

export const ok = (data: unknown, status = 200) =>
  new Response(envelope(true, data, null), { status, headers: { 'content-type': 'application/json' } });

/** A body without the envelope: GET /v1/health answers this way (200 ok, 503 degraded). */
export const bare = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const fail = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  new Response(envelope(false, null, { status, code, message: 'fake', ...extra }), { status, headers: { 'content-type': 'application/json' } });

/** An in-process fake: a `fetch` that records each request and answers from the first handler that returns a Response. */
export function fakeIsnap(handlers: Handler[]) {
  const requests: Recorded[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const r: Recorded = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    requests.push(r);
    for (const h of handlers) {
      const res = await h(r, init);
      if (res) return res;
    }
    return fail(404, 'not_found');
  }) as typeof fetch;
  return { fetch: fetchImpl, requests };
}

export const fakeMessage = (extra: Record<string, unknown> = {}) => ({
  id: 'msg_FakeMessage0000000000000001',
  line_id: 'line_FakeLine000000000000000001',
  direction: 'outbound',
  kind: 'message',
  to: '+12025550110',
  from: '+12025550100',
  body: 'Hello',
  channel: 'auto',
  service: null,
  status: 'queued',
  effect: null,
  reply_to_message_id: null,
  use_typing_indicator: false,
  metadata: { inbox_send_id: 'key-1' },
  system: false,
  attachments: [],
  reactions: [],
  scheduled_for: null,
  schedule_reason: null,
  reply_lane: false,
  priority: false,
  ignore_quiet_hours: false,
  cancel_on_reply: false,
  contact_origin: null,
  queue_info: { queue_position: 0, is_new_contact: false },
  created_at: '2026-12-01T10:00:00Z',
  queued_at: '2026-12-01T10:00:00Z',
  sent_at: null,
  delivered_at: null,
  read_at: null,
  failed_at: null,
  cancelled_at: null,
  error_code: null,
  error_message: null,
  ...extra,
});

// ── the fake iSnap server ──────────────────────────────────────────────────

export const FAKE_LINE = {
  id: 'line_FakeLine000000000000000001',
  phone_number: '+12025550100',
  billing_tier: 'rental_iphone',
  byod: false,
  shared: false,
  test_line: false,
  inbound_only: false,
  capabilities: ['imessage', 'sms'],
  status: 'active',
  cancel_at: null,
  pending_variant: null,
  metadata: null,
  health_score: null,
  created_at: '2026-01-01T00:00:00.000Z',
};
export const FAKE_CONTACT = '+12025550110';

type Msg = ReturnType<typeof fakeMessage>;
/** A chat's health as iSnap sends it. `rule` is not in the inbox's ChatHealth view: a served chat leaves it out. */
type Health = { status: 'healthy' | 'at_risk' | 'critical'; reason: 'no_reply_streak' | null; rule: 'chat-health/1'; unanswered_outbound: number; last_inbound_at: string | null; last_outbound_at: string | null };
type Chat = { id: string; line_id: string; contact_handle: string; is_group: boolean; member_count: null; outbound_number: null; last_message_at: string; health: Health };

const iso = (ms = Date.now()) => new Date(ms).toISOString();
const page = (items: unknown[]) => ({ items, has_more: false, next_cursor: null });
const health = (last_inbound_at: string | null, last_outbound_at: string | null, unanswered: number): Health => ({
  status: unanswered >= 4 ? 'critical' : unanswered >= 2 ? 'at_risk' : 'healthy',
  reason: unanswered >= 2 ? 'no_reply_streak' : null,
  rule: 'chat-health/1',
  unanswered_outbound: unanswered,
  last_inbound_at,
  last_outbound_at,
});

/** The world behind the server: one line, its chats and messages, the event log and the open streams. */
export function fakeWorld() {
  const line: Record<string, unknown> = { ...FAKE_LINE };
  let n = 0;
  const id = (prefix: string) => `${prefix}_Fake${String((n += 1)).padStart(21, "0")}`;
  const chats = new Map<string, Chat>();
  const messages: Msg[] = [];
  const events: Record<string, unknown>[] = [];
  const streams = new Set<ServerResponse>();
  const sends = new Map<string, Msg>();
  /** Sends that wait because of /_fake/hold, or null when nothing is held. */
  let held: (() => void)[] | null = null;
  const hold = (on: boolean) => {
    const waiting = held ?? [];
    held = on ? waiting : null;
    if (!on) for (const go of waiting) go();
    return { waiting: held?.length ?? 0 };
  };

  /** The chat with a contact, made at the first message, with its time and health after a message at `at`. */
  const chatFor = (handle: string, at: string, direction: 'inbound' | 'outbound'): Chat => {
    let c = [...chats.values()].find((x) => x.contact_handle === handle);
    if (!c) {
      c = { id: id('chat'), line_id: FAKE_LINE.id, contact_handle: handle, is_group: false, member_count: null, outbound_number: null, last_message_at: at, health: health(null, null, 0) };
      chats.set(c.id, c);
    }
    c.last_message_at = at;
    c.health = direction === 'inbound' ? health(at, c.health.last_outbound_at, 0) : health(c.health.last_inbound_at, at, c.health.unanswered_outbound + 1);
    return c;
  };

  /** Records an event and writes it to every open stream; returns how many streams got it. */
  const emit = (event_type: string, data: Record<string, unknown>): number => {
    const event = { api_version: 'v1', event_id: id('evt'), event_type, created_at: iso(), trace_id: '0'.repeat(32), data: { metadata: null, line_metadata: null, ...data } };
    events.push(event);
    for (const s of streams) s.write(`event: ${event_type}\nid: ${event.event_id}\ndata: ${JSON.stringify(event)}\n\n`);
    return streams.size;
  };

  const inbound = (o: { from?: string; body?: string; contact_name?: string | null }) => {
    const at = iso();
    const from = o.from ?? FAKE_CONTACT;
    const chat = chatFor(from, at, 'inbound');
    const m = fakeMessage({ id: id('msg'), direction: 'inbound', to: FAKE_LINE.phone_number, from, body: o.body ?? 'Hello from the fake', service: 'iMessage', status: 'delivered', metadata: null, queue_info: null, created_at: at, queued_at: null, delivered_at: at, chat_id: chat.id });
    messages.push(m);
    const streamed = emit('message.received', { message: m, chat_id: chat.id, contact_name: o.contact_name ?? 'Avery Example', received_at: at });
    return { message_id: m.id, chat_id: chat.id, streamed };
  };

  const send = (r: Recorded): Response => {
    const key = r.headers['idempotency-key'] ?? '';
    const prior = key ? sends.get(key) : undefined;
    if (prior) return ok(prior, 202);
    const b = (r.body ?? {}) as { line_id?: string; to?: string; body?: string; metadata?: Record<string, unknown> };
    if (b.line_id !== FAKE_LINE.id) return fail(404, 'line_not_found');
    const at = iso();
    const chat = chatFor(String(b.to), at, 'outbound');
    const m = fakeMessage({ id: id('msg'), to: b.to, body: b.body ?? null, metadata: b.metadata ?? null, created_at: at, queued_at: at, chat_id: chat.id });
    messages.push(m);
    if (key) sends.set(key, m);
    // The line sends it, then the contact's phone confirms delivery.
    const go = () => {
      setTimeout(() => (Object.assign(m, { status: 'sent', service: 'iMessage', sent_at: iso() }), emit('message.sent', { message: { ...m }, chat_id: chat.id })), 300);
      setTimeout(() => (Object.assign(m, { status: 'delivered', delivered_at: iso() }), emit('message.delivered', { message: { ...m }, chat_id: chat.id })), 600);
    };
    if (held) held.push(go);
    else go();
    return ok({ ...m }, 202);
  };

  /** PATCH /v1/lines/{id}: metadata is merged (null removes a key, a key not sent is kept); the answer has no health_score and no protection. */
  const patchLine = (r: Recorded): Response => {
    const { metadata } = (r.body ?? {}) as { metadata?: Record<string, unknown> };
    if (!metadata) return fail(400, 'no_fields_to_patch');
    const merged = Object.entries({ ...(line.metadata as Record<string, unknown> | null), ...metadata }).filter(([, v]) => v !== null);
    line.metadata = merged.length > 0 ? Object.fromEntries(merged) : null;
    const { health_score: _score, protection: _protection, ...answer } = line;
    return ok(answer);
  };

  const quota = {
    line_id: FAKE_LINE.id,
    daily_new_contacts_used: 0, daily_new_contact_limit: 20, daily_new_frees_at: null,
    daily_known_contacts_used: 0, daily_known_contact_limit: 200, daily_known_frees_at: null,
    daily_messages_used: 0, daily_total_message_limit: 500, daily_total_frees_at: null,
    hourly_messages_used: 0, hourly_message_limit: 100, hourly_frees_at: null,
    minute_messages_used: 0, minute_message_limit: 10, minute_frees_at: null,
    daily_replies_used: 0, daily_reply_limit: 500, daily_reply_frees_at: null,
    buckets_warning: null, priority: null, cold_contacts: null, warming: null,
  };

  /** The iSnap routes the inbox calls. Anything else is 404 `not_found`. */
  const handle = (r: Recorded): Response => {
    const p = r.path.split('/').slice(1); // ['v1', ...]
    const q = r.query;
    const route = `${r.method} /${p.map((s, i) => (i >= 2 && s.includes('_Fake') ? '{id}' : s)).join('/')}`;
    const known = p[2] === FAKE_LINE.id;
    switch (route) {
      case 'GET /v1/lines/my': return ok({ lines: [line] });
      case 'GET /v1/lines/{id}': return known ? ok(line) : fail(404, 'not_found');
      case 'PATCH /v1/lines/{id}': return known ? patchLine(r) : fail(404, 'not_found');
      case 'GET /v1/lines/{id}/health': return fail(403, 'rental_health_not_exposed');
      case 'GET /v1/lines/{id}/quota': return ok(quota);
      case 'GET /v1/lines/{id}/config': return ok({ config: { quota_overflow_behavior: 'queue', timezone: 'America/New_York', default_use_typing_indicator: false, reply_window_hours: 24, activity_curve: [] } });
      case 'GET /v1/lines/{id}/queue': return ok({ summary: { total_queued: 0, total_scheduled: 0, total_delivered_to_device: 0, next_scheduled_at: null, last_scheduled_at: null, timezone: 'America/New_York', waiting_by_reason: null }, items: [], has_more: false, next_cursor: null });
      case 'GET /v1/lines/{id}/health-score': return ok({ items: [] });
      case 'GET /v1/lines/{id}/health-score/report': return ok({ score: 92, band: 'healthy', summary: 'Healthy.', items: [] });
      case 'GET /v1/attention': return ok({ entries: [] });
      case 'GET /v1/health': return bare({ status: 'ok', timestamp: iso(), checks: { database: 'ok' } }); // no envelope, as iSnap sends it
      case 'GET /v1/version': return ok({ version: '2.143.19' });
      case 'GET /v1/fleet/health': return ok({ summary: { median: 90, lowest_tenth: 70, back_per_100: 40, rated: 10, one_way: 0 } });
      case 'GET /v1/webhooks': return ok({ webhooks: [] });
      case 'GET /v1/webhooks/events': return ok(page(events.filter((e) => !q.since || String(e.created_at) >= q.since)));
      case 'GET /v1/chats':
        return ok(page([...chats.values()].filter((c) => (!q.line_id || c.line_id === q.line_id) && (!q.since || c.last_message_at >= q.since))));
      case 'GET /v1/chats/{id}': return chats.has(p[2]!) ? ok(chats.get(p[2]!)) : fail(404, 'not_found');
      case 'GET /v1/chats/{id}/participants': return ok({ items: [] });
      case 'POST /v1/chats/{id}/read': return ok({ read_at: iso(), marked_count: 0 });
      case 'POST /v1/chats/{id}/typing': return ok({ expires_at: iso(Date.now() + 10_000) });
      case 'DELETE /v1/chats/{id}/typing': return ok({});
      case 'GET /v1/messages': {
        const items = messages.filter((m) => (!q.line_id || m.line_id === q.line_id) && (!q.since || m.created_at >= q.since) && (!q.contact || m.to === q.contact || m.from === q.contact));
        return ok(page(q.order === 'desc' ? [...items].reverse() : items));
      }
      case 'GET /v1/messages/{id}': {
        const m = messages.find((x) => x.id === p[2]);
        return m ? ok(m) : fail(404, 'not_found');
      }
      case 'POST /v1/messages': return send(r);
      default:
        if (process.env.FAKE_ISNAP_VERBOSE) console.error(`fake iSnap: no route for ${r.method} ${r.path}`);
        return fail(404, 'not_found');
    }
  };

  const openStream = (r: Recorded, res: ServerResponse) => {
    if (r.headers.authorization !== `Bearer ${process.env.FAKE_ISNAP_KEY ?? 'isnap_test_' + '0'.repeat(64)}`) {
      res.writeHead(401, { 'content-type': 'application/json' }).end(envelope(false, null, { status: 401, code: 'unauthorized', message: 'fake' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write('event: heartbeat\ndata: {}\n\n');
    const beat = setInterval(() => res.write('event: heartbeat\ndata: {}\n\n'), 10_000);
    streams.add(res);
    res.on('close', () => (clearInterval(beat), streams.delete(res)));
  };

  const reconnect = (retry_after_ms = 1000) => {
    const closed = streams.size;
    for (const s of streams) s.end(`event: reconnect_required\ndata: ${JSON.stringify({ retry_after_ms })}\n\n`);
    streams.clear();
    return { closed };
  };

  return { handle, openStream, inbound, reconnect, emit, hold, line, chats, messages, events, streams };
}

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => (text += c));
    req.on('end', () => resolve(text));
  });

const STREAM = '/v1/webhooks/events/stream';

interface Scripted {
  method: string;
  path: string;
  query?: Record<string, string>;
  status: number;
  body: unknown;
}

/**
 * Starts the fake iSnap on 127.0.0.1 (port 0: a free one).
 *
 * `refuseFirstLines`: until the event stream opens, the first `times` reads
 * of the line list get a 429 rate_limit_exceeded. With 3 (a call and its two
 * retries), the first lines refresh of the server under test fails while the
 * pause of P-55 still runs, and the event stream must wait for its end.
 */
export async function startFakeIsnap(port = 0, o: { refuseFirstLines?: { times: number; retry_after: number } } = {}) {
  const world = fakeWorld();
  const requests: Recorded[] = [];
  const scripted: Scripted[] = [];
  let refuse = o.refuseFirstLines?.times ?? 0;

  /** The scripted answer for a request, if any. */
  const answerFor = (r: Recorded): Response | undefined => {
    if (refuse > 0 && r.method === 'GET' && r.path === '/v1/lines/my') {
      refuse -= 1;
      return fail(429, 'rate_limit_exceeded', { retry_after: o.refuseFirstLines!.retry_after });
    }
    const i = scripted.findIndex((x) => x.method === r.method && x.path === r.path && Object.entries(x.query ?? {}).every(([k, v]) => r.query[k] === v));
    if (i < 0) return undefined;
    const [next] = scripted.splice(i, 1);
    return bare(next!.body, next!.status);
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const text = await readBody(req);
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = text;
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
    const r: Recorded = { method: req.method ?? 'GET', path: url.pathname, query: Object.fromEntries(url.searchParams), headers, body, at: Date.now() };
    const json = (data: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    if (r.path === '/_fake/requests') return json(requests);
    if (r.path === '/_fake/state') return json({ streams: world.streams.size });
    if (r.path === '/_fake/inbound' && r.method === 'POST') return json(world.inbound((body ?? {}) as { from?: string; body?: string }));
    if (r.path === '/_fake/reconnect' && r.method === 'POST') return json(world.reconnect((body as { retry_after_ms?: number } | undefined)?.retry_after_ms));
    if (r.path === '/_fake/line' && r.method === 'POST') return json(Object.assign(world.line, body));
    if (r.path === '/_fake/event' && r.method === 'POST') {
      const e = body as { event_type: string; data: Record<string, unknown> };
      return json({ streamed: world.emit(e.event_type, e.data) });
    }
    if (r.path === '/_fake/answer' && r.method === 'POST') return json({ waiting: scripted.push({ method: 'GET', ...(body as Omit<Scripted, 'method'> & { method?: string }) }) });
    if (r.path === '/_fake/hold' && r.method === 'POST') return json(world.hold((body as { on?: boolean } | undefined)?.on === true));
    requests.push(r);
    const stream = r.path === STREAM && r.method === 'GET';
    let answer = answerFor(r);
    if (!answer && stream) {
      world.openStream(r, res);
      r.status = res.statusCode;
      if (r.status === 200) refuse = 0;
      return;
    }
    answer ??= world.handle(r);
    r.status = answer.status;
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(await answer.text());
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : port}`;
  return {
    url,
    world,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of world.streams) s.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const fake = await startFakeIsnap(Number(process.argv[2] ?? 0));
  console.log(`fake iSnap on ${fake.url}`);
}
