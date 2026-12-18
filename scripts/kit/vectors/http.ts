/**
 * kit/vectors/http-cases.json: requests to the app's /api routes and what the
 * reference answers, generated through its own route handlers and proxy
 * (scripts/kit/router.ts) in demo mode, freshly reset, in order.
 */
import { route } from '../router';

type Body = { json: unknown } | { text: string } | { multipart: { name: string; filename: string; content_type: string; content_base64: string }[] } | null;

export interface HttpCase {
  name: string;
  method: string;
  /** May hold {{chat:<handle>}} or {{line:<phone>}}: the replayer puts the demo id there. */
  path: string;
  /** Values may hold {{host}}: the Host header the request carries. */
  headers: Record<string, string>;
  body: Body;
  expect: { status: number; code: string | null; issues: { path: string; code: string }[] | null; count?: number };
}

const AVERY = '+12025550110';
const GROUP = '+12025550113';
const FINLEY = 'finley@example.com';
const IPHONE = '+12025550100';
/** No Origin and no Sec-Fetch-Site: the CSRF check passes whatever the Host header is (P-21). */
const ORIGIN = {};
/** The Host header the replay sends: the generator runs the router with Host: localhost. */
const HOST = 'localhost';
let k = 0;
const key = () => `kit-http-${String((k += 1)).padStart(4, '0')}`;

/** The id behind a {{chat:…}} or {{line:…}} placeholder, read from the API like a replayer would. */
async function resolve(text: string): Promise<string> {
  text = text.replaceAll('{{host}}', HOST);
  const chats = (await (await route('GET', '/api/chats')).json()).items as { id: string; contact_handle: string; is_group: boolean }[];
  const lines = (await (await route('GET', '/api/lines')).json()) as { id: string; phone_number: string }[];
  return text
    .replace(/\{\{chat:([^}]+)\}\}/g, (_, h: string) => chats.find((c) => c.contact_handle === h && (h === GROUP) === c.is_group)!.id)
    .replace(/\{\{line:([^}]+)\}\}/g, (_, p: string) => lines.find((l) => l.phone_number === p)!.id);
}

export async function runHttpCase(c: Omit<HttpCase, 'expect'>): Promise<HttpCase['expect']> {
  const path = await resolve(c.path);
  let body: BodyInit | null = null;
  const headers: Record<string, string> = Object.fromEntries(Object.entries(c.headers).map(([k, v]) => [k, v.replaceAll('{{host}}', HOST)]));
  if (c.body && 'json' in c.body) {
    body = new TextEncoder().encode(await resolve(JSON.stringify(c.body.json)));
    headers['content-type'] ??= 'application/json';
  } else if (c.body && 'text' in c.body) {
    body = new TextEncoder().encode(c.body.text);
    headers['content-type'] ??= 'application/json';
  } else if (c.body && 'multipart' in c.body) {
    // By hand, as the conformance suite does: FormData leaves out a file name that is empty.
    const boundary = 'kit-http-cases-boundary';
    const parts = c.body.multipart.flatMap((p) => [
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: ${p.content_type}\r\n\r\n`),
      Buffer.from(p.content_base64, 'base64'),
      Buffer.from('\r\n'),
    ]);
    body = new Uint8Array(Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]));
    headers['content-type'] = `multipart/form-data; boundary=${boundary}`;
  }
  const res = await route(c.method, path, { headers, body });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  const error = data && typeof data === 'object' && !Array.isArray(data) && 'error' in data ? (data.error as { code: string; issues: { path: string; code: string }[] }) : null;
  return {
    status: res.status,
    code: error?.code ?? null,
    issues: error ? error.issues : null,
    ...(Array.isArray(data) ? { count: data.length } : {}),
  };
}

export function httpCaseList(): Omit<HttpCase, 'expect'>[] {
  const send = (name: string, json: unknown, headers: Record<string, string> = ORIGIN): Omit<HttpCase, 'expect'> => ({ name, method: 'POST', path: '/api/messages', headers, body: { json } });
  const chat = `{{chat:${AVERY}}}`;
  const file = (filename: string, content_type: string, bytes: number) => ({ name: 'file', filename, content_type, content_base64: Buffer.alloc(bytes, 120).toString('base64') });
  return [
    // sends
    send('send: a body of 5,000 characters is accepted', { key: key(), chat_id: chat, body: 'x'.repeat(5000) }),
    send('send: a body of 5,001 characters is refused', { key: key(), chat_id: chat, body: 'x'.repeat(5001) }),
    send('send: no key', { chat_id: chat, body: 'Hello' }),
    send('send: a key of 7 characters', { key: 'abcdefg', chat_id: chat, body: 'Hello' }),
    send('send: a key with a character outside A-Z a-z 0-9 _ -', { key: 'kit-http-key!', chat_id: chat, body: 'Hello' }),
    send('send: a key of 129 characters', { key: 'k'.repeat(129), chat_id: chat, body: 'Hello' }),
    send('send: neither chat_id nor line_id', { key: key(), to: AVERY, body: 'Hello' }),
    send('send: an unknown chat', { key: key(), chat_id: 'chat_Unknown000000000000000001', body: 'Hello' }),
    send('send: an unknown line', { key: key(), line_id: 'line_Unknown000000000000000001', to: AVERY, body: 'Hello' }),
    send('send: line_id without to', { key: key(), line_id: `{{line:${IPHONE}}}`, body: 'Hello' }),
    send('send: to an email address', { key: key(), line_id: `{{line:${IPHONE}}}`, to: FINLEY, body: 'Hello' }),
    send('send: to text that is not a number', { key: key(), line_id: `{{line:${IPHONE}}}`, to: 'not a number', body: 'Hello' }),
    send('send: into a group chat', { key: key(), chat_id: `{{chat:${GROUP}}}`, body: 'Hello' }),
    send('send: an empty body and no file', { key: key(), chat_id: chat, body: '' }),
    send('send: a body of spaces only', { key: key(), chat_id: chat, body: '   ' }),
    send('send: two attachments', { key: key(), chat_id: chat, body: 'Two files', attachments: ['att_A', 'att_B'] }),
    { name: 'send: a body that is not JSON', method: 'POST', path: '/api/messages', headers: ORIGIN, body: { text: '{"key":' } },
    { name: 'send: an empty request body', method: 'POST', path: '/api/messages', headers: ORIGIN, body: null },
    send('send: the same key with another payload', { key: 'kit-http-0001', chat_id: chat, body: 'Another text' }),
    send('send: the same key with the same payload again', { key: 'kit-http-0001', chat_id: chat, body: 'x'.repeat(5000) }),
    // fields of the wrong JSON type (P-8), and JSON that is not an object (P-9)
    send('send: a key that is a number', { key: 12345678, chat_id: chat, body: 'Hello' }),
    send('send: a chat_id that is a number', { key: key(), chat_id: 5, body: 'Hello' }),
    send('send: a body that is a number', { key: key(), chat_id: chat, body: 42 }),
    send('send: a body of null counts as no body', { key: key(), chat_id: chat, body: null }),
    send('send: attachments that are not a list', { key: key(), chat_id: chat, body: 'Hello', attachments: 'att_A' }),
    send('send: attachments with null in the list', { key: key(), chat_id: chat, body: 'Hello', attachments: [null] }),
    send('send: use_typing_indicator that is not true or false', { key: key(), chat_id: chat, body: 'Hello', use_typing_indicator: 'yes' }),
    send('send: a JSON list counts as an empty object', []),
    // lines
    { name: 'line label: 40 characters', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { json: { label: 'L'.repeat(40) } } },
    { name: 'line label: 41 characters', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { json: { label: 'L'.repeat(41) } } },
    { name: 'line label: 40 characters inside spaces (trimmed)', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { json: { label: `  ${'L'.repeat(40)}  ` } } },
    { name: 'line label: null removes it', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { json: { label: null } } },
    { name: 'line owned_since: not a date', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { json: { owned_since: 'last tuesday' } } },
    { name: 'line owned_since: a date is stored in UTC with milliseconds', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { json: { owned_since: '2026-11-30T09:00:00-05:00' } } },
    { name: 'line owned_since: a date alone (what the UI sends) is UTC midnight', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { json: { owned_since: '2026-11-30' } } },
    { name: 'line owned_since: a date-time in UTC with a fraction', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { json: { owned_since: '2026-11-30T14:00:00.000Z' } } },
    { name: 'line owned_since: null clears it', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { json: { owned_since: null } } },
    { name: 'line label: a number', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { json: { label: 123 } } },
    { name: 'line owned_since: a number', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { json: { owned_since: 5 } } },
    { name: 'line patch: not JSON', method: 'PATCH', path: `/api/lines/{{line:${IPHONE}}}`, headers: ORIGIN, body: { text: 'label=x' } },
    { name: 'line: unknown id', method: 'GET', path: '/api/lines/line_Unknown000000000000000001', headers: {}, body: null },
    { name: 'line health: unknown id', method: 'GET', path: '/api/lines/line_Unknown000000000000000001/health', headers: {}, body: null },
    // lookup
    { name: 'lookup: a handle of 320 characters', method: 'POST', path: '/api/lookup', headers: ORIGIN, body: { json: { handle: `${'a'.repeat(308)}@example.com` } } },
    { name: 'lookup: a handle of 321 characters', method: 'POST', path: '/api/lookup', headers: ORIGIN, body: { json: { handle: `${'a'.repeat(309)}@example.com` } } },
    { name: 'lookup: no handle', method: 'POST', path: '/api/lookup', headers: ORIGIN, body: { json: {} } },
    { name: 'lookup: an empty handle', method: 'POST', path: '/api/lookup', headers: ORIGIN, body: { json: { handle: '' } } },
    { name: 'lookup: a handle that is a number', method: 'POST', path: '/api/lookup', headers: ORIGIN, body: { json: { handle: 123 } } },
    { name: 'lookup: a known demo contact', method: 'POST', path: '/api/lookup', headers: ORIGIN, body: { json: { handle: AVERY } } },
    { name: "lookup: a JSON body with another Content-Type (curl's default) reads the same", method: 'POST', path: '/api/lookup', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: { json: { handle: AVERY } } },
    // search
    { name: 'search: 1 character gives no results', method: 'POST', path: '/api/search', headers: ORIGIN, body: { json: { terms: 'P' } } },
    { name: 'search: 2 characters', method: 'POST', path: '/api/search', headers: ORIGIN, body: { json: { terms: 'PM' } } },
    { name: 'search: 2 characters inside spaces', method: 'POST', path: '/api/search', headers: ORIGIN, body: { json: { terms: '  PM  ' } } },
    { name: 'search: 200 characters', method: 'POST', path: '/api/search', headers: ORIGIN, body: { json: { terms: 'Q'.repeat(200) } } },
    { name: 'search: 201 characters are cut to 200', method: 'POST', path: '/api/search', headers: ORIGIN, body: { json: { terms: 'Q'.repeat(201) } } },
    { name: 'search: no terms', method: 'POST', path: '/api/search', headers: ORIGIN, body: { json: {} } },
    { name: 'search: not JSON', method: 'POST', path: '/api/search', headers: ORIGIN, body: { text: 'terms' } },
    { name: 'search: terms that are a number', method: 'POST', path: '/api/search', headers: ORIGIN, body: { json: { terms: 5 } } },
    // reactions and cards
    { name: 'reaction: an unknown type', method: 'POST', path: '/api/messages/msg_Unknown0000000000000000001/reactions', headers: ORIGIN, body: { json: { type: 'wink' } } },
    { name: 'reaction: no type', method: 'POST', path: '/api/messages/msg_Unknown0000000000000000001/reactions', headers: ORIGIN, body: { json: {} } },
    { name: 'reaction: a type that is a number', method: 'POST', path: '/api/messages/msg_Unknown0000000000000000001/reactions', headers: ORIGIN, body: { json: { type: 1 } } },
    { name: 'contact card: no phone, email or organization', method: 'POST', path: `/api/chats/${chat}/contact-card`, headers: ORIGIN, body: { json: { key: key(), card: { first_name: 'Avery' } } } },
    { name: 'contact card: no first name', method: 'POST', path: `/api/chats/${chat}/contact-card`, headers: ORIGIN, body: { json: { key: key(), card: { first_name: '  ', phone_numbers: [AVERY] } } } },
    { name: 'contact card: a card that is text', method: 'POST', path: `/api/chats/${chat}/contact-card`, headers: ORIGIN, body: { json: { key: key(), card: 'Avery' } } },
    { name: 'contact card: a first name that is a number', method: 'POST', path: `/api/chats/${chat}/contact-card`, headers: ORIGIN, body: { json: { key: key(), card: { first_name: 5, phone_numbers: [AVERY] } } } },
    { name: 'contact card: phone_numbers that are not a list', method: 'POST', path: `/api/chats/${chat}/contact-card`, headers: ORIGIN, body: { json: { key: key(), card: { first_name: 'Avery', phone_numbers: AVERY } } } },
    { name: 'contact card: emails with null in the list', method: 'POST', path: `/api/chats/${chat}/contact-card`, headers: ORIGIN, body: { json: { key: key(), card: { first_name: 'Avery', emails: ['avery@example.com', null] } } } },
    { name: 'contact card: into a group', method: 'POST', path: `/api/chats/{{chat:${GROUP}}}/contact-card`, headers: ORIGIN, body: { json: { key: key(), card: { first_name: 'Avery', phone_numbers: [AVERY] } } } },
    { name: 'contact card: to an email contact', method: 'POST', path: `/api/chats/{{chat:${FINLEY}}}/contact-card`, headers: ORIGIN, body: { json: { key: key(), card: { first_name: 'Avery', phone_numbers: [AVERY] } } } },
    // uploads
    { name: 'upload: no file field', method: 'POST', path: '/api/attachments', headers: ORIGIN, body: { multipart: [] } },
    { name: 'upload: an empty file', method: 'POST', path: '/api/attachments', headers: ORIGIN, body: { multipart: [file('empty.txt', 'text/plain', 0)] } },
    { name: 'upload: a file name of 256 characters', method: 'POST', path: '/api/attachments', headers: ORIGIN, body: { multipart: [file(`${'n'.repeat(252)}.txt`, 'text/plain', 3)] } },
    { name: 'upload: a file with an empty name', method: 'POST', path: '/api/attachments', headers: ORIGIN, body: { multipart: [file('', 'text/plain', 3)] } },
    { name: 'upload: a small file', method: 'POST', path: '/api/attachments', headers: ORIGIN, body: { multipart: [file('note.txt', 'text/plain', 3)] } },
    // chats
    { name: 'chats: a list request that is not JSON counts as {}', method: 'POST', path: '/api/chats', headers: ORIGIN, body: { text: 'search=x' } },
    { name: 'chats: a JSON list counts as {}', method: 'POST', path: '/api/chats', headers: ORIGIN, body: { json: [] } },
    { name: 'chats: a search that is a number', method: 'POST', path: '/api/chats', headers: ORIGIN, body: { json: { search: 5 } } },
    { name: 'chat: unknown id', method: 'GET', path: '/api/chats/chat_Unknown000000000000000001', headers: {}, body: null },
    { name: 'chat thread: unknown id', method: 'GET', path: '/api/chats/chat_Unknown000000000000000001/messages', headers: {}, body: null },
    { name: 'mark read: a body that is not JSON counts as {}', method: 'POST', path: `/api/chats/{{chat:${GROUP}}}/read`, headers: ORIGIN, body: { text: 'manual' } },
    { name: 'mark read: manual that is not true or false', method: 'POST', path: `/api/chats/${chat}/read`, headers: ORIGIN, body: { json: { manual: 'yes' } } },
    { name: 'typing: unknown chat', method: 'POST', path: '/api/chats/chat_Unknown000000000000000001/typing', headers: ORIGIN, body: null },
    // settings, demo, login
    { name: 'webhook action: unknown action', method: 'POST', path: '/api/settings/webhooks', headers: ORIGIN, body: { json: { action: 'delete' } } },
    { name: 'webhook action: replay without a delivery id', method: 'POST', path: '/api/settings/webhooks', headers: ORIGIN, body: { json: { action: 'replay', id: 'wh_DemoSubscription0000000001' } } },
    { name: 'demo: unknown action', method: 'POST', path: '/api/demo', headers: ORIGIN, body: { json: { action: 'explode' } } },
    { name: 'demo: inbound without chat_id', method: 'POST', path: '/api/demo', headers: ORIGIN, body: { json: { action: 'inbound' } } },
    { name: 'demo: inbound into an unknown chat answers null', method: 'POST', path: '/api/demo', headers: ORIGIN, body: { json: { action: 'inbound', chat_id: 'chat_Unknown000000000000000001' } } },
    { name: 'login: without APP_PASSWORD any request is ok', method: 'POST', path: '/api/login', headers: ORIGIN, body: { json: { password: 'anything' } } },
    // origin (CSRF)
    send('origin: another host is refused', { key: key(), chat_id: chat, body: 'Hello' }, { origin: 'https://elsewhere.example.com' }),
    send('origin: the same host with another port is refused', { key: key(), chat_id: chat, body: 'Hello' }, { origin: 'https://inbox.example.com:8443', 'x-forwarded-host': 'inbox.example.com' }),
    send('origin: a value that is not a URL is refused', { key: key(), chat_id: chat, body: 'Hello' }, { origin: 'null' }),
    send('origin: X-Forwarded-Host is compared when present', { key: key(), chat_id: chat, body: 'x' }, { origin: 'https://inbox.example.com', 'x-forwarded-host': 'inbox.example.com' }),
    send('origin: X-Forwarded-Host wins over Host', { key: key(), chat_id: chat, body: 'x' }, { origin: 'http://{{host}}', 'x-forwarded-host': 'inbox.example.com' }),
    send('origin: none, Sec-Fetch-Site cross-site is refused', { key: key(), chat_id: chat, body: 'x' }, { 'sec-fetch-site': 'cross-site' }),
    send('origin: none, Sec-Fetch-Site same-origin passes', { key: key(), chat_id: chat, body: 'x' }, { 'sec-fetch-site': 'same-origin' }),
    send('origin: none and no Sec-Fetch-Site passes', { key: key(), chat_id: chat, body: 'x' }, {}),
    { name: 'origin: a GET from another origin is not checked', method: 'GET', path: '/api/lines', headers: { origin: 'https://elsewhere.example.com' }, body: null },
    { name: 'origin: the webhook receiver is not checked (and refuses in demo mode)', method: 'POST', path: '/api/webhooks/isnap', headers: { origin: 'https://elsewhere.example.com' }, body: { text: '{}' } },
    { name: 'origin: DELETE from another origin is refused', method: 'DELETE', path: `/api/chats/${chat}/read`, headers: { origin: 'https://elsewhere.example.com' }, body: null },
    // unknown paths and methods
    { name: 'unknown /api path: GET', method: 'GET', path: '/api/nothing-here', headers: {}, body: null },
    { name: 'unknown /api path: POST', method: 'POST', path: '/api/nothing/here', headers: ORIGIN, body: { json: {} } },
    { name: 'unknown /api path: DELETE under a known prefix', method: 'DELETE', path: `/api/chats/${chat}/unknown`, headers: ORIGIN, body: null },
    { name: 'unknown /api path: PUT', method: 'PUT', path: '/api/nothing-here', headers: ORIGIN, body: { json: {} } },
    { name: 'unknown /api path from another origin: CSRF first', method: 'POST', path: '/api/nothing-here', headers: { origin: 'https://elsewhere.example.com' }, body: { json: {} } },
    { name: 'a known path with a method it does not handle: 405', method: 'PUT', path: '/api/messages', headers: ORIGIN, body: { json: {} } },
  ];
}
