/**
 * A fake iSnap HTTP API for the live adapter's contract tests: canned
 * `{ success, data }` envelopes built from fictional data, passed to the SDK
 * through its `fetch` option. No request leaves the process.
 */
export interface Recorded {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
}

type Handler = (r: Recorded, init?: RequestInit) => Response | Promise<Response> | undefined;

export const ok = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: true, data, error: null, trace_id: 'trace_fake', request_id: 'req_fake' }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export const fail = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ success: false, data: null, error: { status, code, message: 'fake', ...extra }, trace_id: 'trace_fake', request_id: 'req_fake' }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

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
