/**
 * kit/vectors/webhook.json: Standard Webhooks verification, as the reference
 * receiver does it (lib/webhook.ts over the SDK's verifyWebhook). Inputs are
 * built here; every expected result comes from running the reference.
 */
import { createHash, createHmac } from 'node:crypto';
import { verifyWebhook } from '@isnap/sdk';
import { receiveWebhook } from '@/lib/webhook';
import { Store } from '@/lib/store/queries';
import { openDatabase } from '@/lib/store/db';

export const DOCS_SECRET = 'whsec_00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const OTHER_SECRET = 'whsec_ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100';
const DOCS_ID = 'evt_2Yc8RkP4mWq7Lx3Nv9Tb5Hs1D';
const DOCS_TS = 1760000000;
const DOCS_BODY =
  '{"api_version":"v1","event_id":"evt_2Yc8RkP4mWq7Lx3Nv9Tb5Hs1D","event_type":"webhook.test","created_at":"2025-10-09T08:53:20.000Z","trace_id":"0af7651916cd43dd8448eb211c80319c","data":{"webhook_id":"11111111-2222-3333-4444-555555555555","probe":true,"metadata":null,"line_metadata":null}}';
const DOCS_SIG = 'v1,ushTjsgTdwRRBRQL1d56b6HFFwfVHNqiwwtkAn0HlsI=';
const HEX_MISTAKE = 'v1,29SNUfgyZggRY4lxdCHTW2jcxTEA11sbup1oHxq0F0c=';

export type Expect = 'ok' | 'no_secret' | 'missing_header' | 'bad_timestamp' | 'timestamp_out_of_range' | 'bad_signature' | 'invalid_event';

export interface WebhookCase {
  name: string;
  secrets: string[];
  now: number;
  headers: [string, string][];
  body_base64: string;
  body_sha256: string;
  expect: Expect;
  /** What the receiver answers: 204 stores the event for processing unless it is webhook.test. */
  status: 204 | 400;
  stored: boolean;
}

const sign = (secret: string, id: string, ts: string | number, body: string) =>
  'v1,' + createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64')).update(`${id}.${ts}.${body}`).digest('base64');

/** Classifies the SDK's refusal. Tooling only: the app never branches on a message. */
function classify(message: string): Expect {
  if (message.startsWith('Missing ')) return 'missing_header';
  if (message.startsWith('Malformed ')) return 'bad_timestamp';
  if (message.includes('outside the')) return 'timestamp_out_of_range';
  if (message.startsWith('No webhook secret')) return 'no_secret';
  if (message.includes('no v1 signature') || message.includes('did not match')) return 'bad_signature';
  if (message.startsWith('Webhook body') || message.startsWith('Webhook envelope')) return 'invalid_event';
  throw new Error(`unclassified verifier error: ${message}`);
}

/** Runs one case through the reference: the receiver for the answer, the SDK verifier it calls for the reason. */
export function runWebhookCase(c: Omit<WebhookCase, 'expect' | 'status' | 'stored' | 'body_sha256'>): { expect: Expect; status: 204 | 400; stored: boolean } {
  const body = Buffer.from(c.body_base64, 'base64').toString('utf8'); // the reference verifies the body as text
  const headers = new Headers();
  for (const [k, v] of c.headers) headers.append(k, v);
  const store = new Store(openDatabase(null));
  const result = receiveWebhook(body, headers, c.secrets, store, () => c.now);
  const stored = store.inboxEvents().length > 0;
  let expect: Expect = 'ok';
  if (c.secrets.length === 0) expect = 'no_secret';
  else {
    try {
      verifyWebhook(body, headers, c.secrets, { now: () => c.now });
    } catch (err) {
      expect = classify((err as Error).message);
    }
  }
  if ((expect === 'ok') !== (result.status === 204)) throw new Error('receiver and verifier disagree');
  return { expect, status: result.status, stored };
}

export function webhookVectors() {
  const base = (body = DOCS_BODY) => ({ body_base64: Buffer.from(body, 'utf8').toString('base64'), body_sha256: createHash('sha256').update(body, 'utf8').digest('hex') });
  const h = (sig = DOCS_SIG, ts: string = String(DOCS_TS), id = DOCS_ID): [string, string][] => [
    ['webhook-id', id],
    ['webhook-timestamp', ts],
    ['webhook-signature', sig],
  ];
  const cases: Omit<WebhookCase, 'expect' | 'status' | 'stored'>[] = [];
  const add = (name: string, init: Partial<Omit<WebhookCase, 'expect' | 'status' | 'stored'>> & { body?: string }) => {
    const { body, ...rest } = init;
    cases.push({ name, secrets: [DOCS_SECRET], now: DOCS_TS, headers: h(), ...base(body), ...rest });
  };

  add('the docs vector is accepted', {});
  add('the hex-decoding mistake is refused', { headers: h(HEX_MISTAKE) });
  add('now = timestamp + 300 is accepted', { now: DOCS_TS + 300 });
  add('now = timestamp + 301 is refused', { now: DOCS_TS + 301 });
  add('now = timestamp - 300 is accepted', { now: DOCS_TS - 300 });
  add('now = timestamp - 301 is refused', { now: DOCS_TS - 301 });
  add('rotation: [wrong, right] is accepted', { secrets: [OTHER_SECRET, DOCS_SECRET] });
  add('rotation: [right, wrong] is accepted', { secrets: [DOCS_SECRET, OTHER_SECRET] });
  add('a wrong secret is refused', { secrets: [OTHER_SECRET] });
  add('no secret is refused', { secrets: [] });
  add('no secret is refused before the headers are read', { secrets: [], headers: h().slice(1) });
  add('a secret without the whsec_ prefix is decoded the same way', { secrets: [DOCS_SECRET.slice('whsec_'.length)] });
  add('webhook-id missing', { headers: h().filter(([k]) => k !== 'webhook-id') });
  add('webhook-timestamp missing', { headers: h().filter(([k]) => k !== 'webhook-timestamp') });
  add('webhook-signature missing', { headers: h().filter(([k]) => k !== 'webhook-signature') });
  add('webhook-timestamp empty counts as missing', { headers: h(DOCS_SIG, '') });
  add('timestamp with a plus sign', { headers: h(DOCS_SIG, '+1760000000') });
  add('timestamp with a leading space: header values are trimmed', { headers: h(DOCS_SIG, ' 1760000000') });
  add('timestamp with a trailing tab: header values are trimmed', { headers: h(DOCS_SIG, '1760000000\t') });
  add('timestamp with a space inside', { headers: h(DOCS_SIG, '1760 000000') });
  add('timestamp with a decimal point', { headers: h(DOCS_SIG, '1760000000.0') });
  add('timestamp in exponent form', { headers: h(DOCS_SIG, '1.76e9') });
  add('timestamp zero', { headers: h(DOCS_SIG, '0'), now: 0 });
  add('a 20-digit timestamp is a number out of range', { headers: h(DOCS_SIG, '17600000000000000000') });
  add('a 400-digit timestamp is malformed (not a finite number)', { headers: h(DOCS_SIG, '9'.repeat(400)) });
  add('a leading zero: the signed content uses the number, not the header text', { headers: h(DOCS_SIG, '01760000000') });
  add('a leading zero signed over the header text is refused', { headers: h(sign(DOCS_SECRET, DOCS_ID, '01760000000', DOCS_BODY), '01760000000') });
  add('v1,bad v1,good is accepted', { headers: h(`v1,bad ${DOCS_SIG}`) });
  add('two spaces between entries', { headers: h(`v1,bad  ${DOCS_SIG}`) });
  add('a broken-base64 entry next to a good one is accepted', { headers: h(`v1,@@@not*base64@@@ ${DOCS_SIG}`) });
  add('v2,<good> is refused', { headers: h('v2,' + DOCS_SIG.slice(3)) });
  add('V1,<good> (upper case) is refused', { headers: h('V1,' + DOCS_SIG.slice(3)) });
  add('a good signature without its = padding is accepted', { headers: h(DOCS_SIG.replace(/=+$/, '')) });
  // A timestamp whose signature holds + and /, to show the base64url alphabet is accepted as well.
  let ts = DOCS_TS;
  while (!/[+/]/.test(sign(DOCS_SECRET, DOCS_ID, ts, DOCS_BODY))) ts += 1;
  const plain = sign(DOCS_SECRET, DOCS_ID, ts, DOCS_BODY);
  add('a signature with + and / is accepted', { now: ts, headers: h(plain, String(ts)) });
  add('the same signature in the base64url alphabet is accepted', { now: ts, headers: h(plain.replace(/\+/g, '-').replace(/\//g, '_'), String(ts)) });
  const changed = DOCS_BODY.replace('"probe":true', '"probe":tru3');
  add('one byte of the body changed is refused', { body: changed });
  add('the same JSON re-serialized is refused', { body: JSON.stringify(JSON.parse(DOCS_BODY), null, 2) });
  add('upper-case header names are accepted', { headers: h().map(([k, v]) => [k.toUpperCase(), v]) });
  add('repeated webhook-signature headers are joined with ", "', { headers: [...h().filter(([k]) => k !== 'webhook-signature'), ['webhook-signature', 'v1,wrong'], ['webhook-signature', DOCS_SIG]] });
  add('repeated webhook-id headers are joined with ", " (then the signature fails)', { headers: [...h(), ['webhook-id', 'evt_Other00000000000000000001']] });
  const notEvent = '{"hello":"world"}';
  add('a correctly signed body that is not an event', { body: notEvent, headers: h(sign(DOCS_SECRET, DOCS_ID, DOCS_TS, notEvent)) });
  const received = JSON.stringify({
    api_version: 'v1', event_id: 'evt_KitVector0000000000000001', event_type: 'message.received', created_at: '2026-12-01T10:00:00.000Z',
    trace_id: '0123456789abcdef0123456789abcdef',
    data: { message: { id: 'msg_KitVector0000000000000001', line_id: 'line_KitVector000000000000001', direction: 'inbound', status: 'delivered', created_at: '2026-12-01T10:00:00.000Z', body: 'Café ✓ — on my way' }, chat_id: 'chat_KitVector000000000000001', metadata: null, line_metadata: null },
  });
  add('a signed event with non-ASCII UTF-8 text is accepted and stored', {
    body: received,
    headers: h(sign(DOCS_SECRET, 'evt_KitVector0000000000000001', DOCS_TS, received), String(DOCS_TS), 'evt_KitVector0000000000000001'),
  });

  return {
    note:
      'Standard Webhooks verification as the reference receiver does it. The signed content is "<webhook-id>.<webhook-timestamp as a decimal number>.<raw body>"; the key is the base64 decoding of the secret after an optional whsec_ prefix. Every body is valid UTF-8: the reference verifies the body decoded as text while the other versions verify raw bytes, and the two agree only on valid UTF-8 (a body that is not UTF-8 is outside the contract). body_base64 holds the exact bytes; body_sha256 is their SHA-256 in hex. headers is a list of [name, value] in arrival order: a repeated name is joined with ", " in that order, and values are trimmed of leading and trailing spaces and tabs, as HTTP and Fetch Headers do. now is the clock in Unix seconds. expect is the verifier result; status and stored are what POST /api/webhooks/isnap does with it (webhook.test is acknowledged and not stored). PORTING.md gives the order of the checks.',
    expect_values: ['ok', 'no_secret', 'missing_header', 'bad_timestamp', 'timestamp_out_of_range', 'bad_signature', 'invalid_event'],
    cases: cases.map((c) => ({ ...c, ...runWebhookCase(c) })),
  };
}
