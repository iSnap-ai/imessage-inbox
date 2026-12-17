import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Ajv } from 'ajv';
import { route } from '@/scripts/kit/router';
import { resetDemo } from '@/scripts/kit/vectors/http-run';

/**
 * The generated contract against the demo's real answers: every GET
 * operation of kit/contract/routes.json, and a few writes, validated with
 * ajv against kit/schemas/view.schema.json. Every *_at value must be UTC
 * with milliseconds.
 */
const schema = JSON.parse(readFileSync('kit/schemas/view.schema.json', 'utf8'));
const routes = JSON.parse(readFileSync('kit/contract/routes.json', 'utf8')) as {
  operations: { id: string; method: string; path: string; responses: Record<string, Record<string, unknown>> }[];
};
const ajv = new Ajv({ allErrors: true, strict: false, discriminator: true });
ajv.addSchema(schema, 'view.schema.json');
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ORIGIN = { origin: 'http://localhost', 'content-type': 'application/json' };

function validator(body: Record<string, unknown>) {
  const ref = (body.$ref ?? (body.items as Record<string, unknown> | undefined)?.$ref) as string;
  const local = { $ref: ref.replace('../schemas/view.schema.json', 'view.schema.json') };
  return ajv.compile(body.type === 'array' ? { type: 'array', items: local } : local);
}

/** Every value of a key ending in _at is null or a timestamp in the stored form. */
function timestamps(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => timestamps(v, `${path}[${i}]`));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const here = `${path}.${k}`;
    const own = k.endsWith('_at') && v !== null && !(typeof v === 'string' && TIMESTAMP.test(v)) ? [`${here}=${JSON.stringify(v)}`] : [];
    return [...own, ...timestamps(v, here)];
  });
}

async function check(id: string, path: string, init: Parameters<typeof route>[2] = {}, method?: string) {
  const op = routes.operations.find((o) => o.id === id)!;
  const res = await route(method ?? op.method, path, init);
  const status = String(res.status);
  const body = await res.json();
  expect(op.responses[status], `${id}: status ${status} ${JSON.stringify(body).slice(0, 200)}`).toBeDefined();
  const validate = validator(op.responses[status]!);
  expect(validate(body), `${id}: ${ajv.errorsText(validate.errors)}`).toBe(true);
  expect(timestamps(body), id).toEqual([]);
  expect(res.headers.get('cache-control'), id).toBe(id === 'appHealth' ? null : 'no-store');
  return body;
}

describe('kit contract against the demo', () => {
  it('every GET answer matches its schema', { timeout: 60_000 }, async () => {
    await resetDemo();
    const app = await check('getApp', '/api/app');
    const lines = app.lines as { id: string; byod: boolean }[];
    const chats = (await check('listChats', '/api/chats')).items as { id: string; is_group: boolean; contact_handle: string }[];
    await check('appHealth', '/api/app-health');
    await check('getStatus', '/api/status?fleet=1');
    await check('getStatus', '/api/status');
    await check('listLines', '/api/lines');
    await check('listAttention', '/api/attention');
    await check('listWebhooks', '/api/settings/webhooks');
    await check('demoCalls', '/api/demo');
    for (const l of lines) {
      await check('getLine', `/api/lines/${l.id}`);
      for (const [id, sub] of [['lineHealth', 'health'], ['lineQuota', 'quota'], ['lineConfig', 'config'], ['lineQueue', 'queue'], ['lineReport', 'report'], ['lineScore', 'score']]) {
        await check(id!, `/api/lines/${l.id}/${sub}`);
      }
    }
    for (const c of chats) {
      await check('getChat', `/api/chats/${c.id}`);
      const thread = await check('chatMessages', `/api/chats/${c.id}/messages`);
      await check('chatParticipants', `/api/chats/${c.id}/participants`);
      for (const m of thread.items as { id: string; attachments: { id: string }[] }[]) {
        await check('getMessage', `/api/messages/${m.id}`);
        for (const a of m.attachments) {
          const res = await route('GET', `/api/files/${a.id}`);
          expect([200, 410]).toContain(res.status);
        }
      }
    }
    await check('getChat', '/api/chats/chat_Unknown000000000000000001').catch(() => undefined);
  });

  it('writes and errors match their schemas', { timeout: 60_000 }, async () => {
    await resetDemo();
    const chats = (await (await route('GET', '/api/chats')).json()).items as { id: string; contact_handle: string; is_group: boolean }[];
    const avery = chats.find((c) => c.contact_handle === '+12025550110' && !c.is_group)!;
    await check('searchChats', '/api/chats', { headers: ORIGIN, body: JSON.stringify({ search: 'Avery' }) });
    await check('markRead', `/api/chats/${avery.id}/read`, { headers: ORIGIN, body: '{}' });
    await check('markUnread', `/api/chats/${avery.id}/read`, { headers: ORIGIN });
    await check('typingStart', `/api/chats/${avery.id}/typing`, { headers: ORIGIN });
    await check('typingStop', `/api/chats/${avery.id}/typing`, { headers: ORIGIN });
    const sent = await check('send', '/api/messages', { headers: ORIGIN, body: JSON.stringify({ key: 'kit-contract-0001', chat_id: avery.id, body: 'Contract check' }) });
    await check('cancelMessage', `/api/messages/${sent.message.id}`, { headers: ORIGIN });
    await check('shareContactCard', `/api/chats/${avery.id}/contact-card`, { headers: ORIGIN, body: JSON.stringify({ key: 'kit-contract-0002', card: { first_name: 'Avery', phone_numbers: ['+12025550110'] } }) });
    await check('lookup', '/api/lookup', { headers: ORIGIN, body: JSON.stringify({ handle: '+12025550150' }) });
    await check('search', '/api/search', { headers: ORIGIN, body: JSON.stringify({ terms: 'PM' }) });
    await check('patchLine', `/api/lines/${(await (await route('GET', '/api/lines')).json())[0].id}`, { headers: ORIGIN, body: JSON.stringify({ label: 'Front desk' }) });
    await check('webhookAction', '/api/settings/webhooks', { headers: ORIGIN, body: JSON.stringify({ action: 'reconcile' }) });
    await check('demoAction', '/api/demo', { headers: ORIGIN, body: JSON.stringify({ action: 'inbound', chat_id: avery.id }) });
    await check('logout', '/api/logout', { headers: ORIGIN }).catch(() => undefined); // cookies() needs a Next request scope
    const form = new FormData();
    form.append('file', new File([Buffer.from('hello')], 'note.txt', { type: 'text/plain' }));
    const up = await check('upload', '/api/attachments', { headers: { origin: 'http://localhost' }, body: form });
    await check('attachmentStatus', `/api/attachments/${up.attachmentId}`);
    // Error answers use the one envelope.
    const envelope = ajv.compile({ $ref: 'view.schema.json#/definitions/ApiErrorBody' });
    for (const [method, path, body] of [
      ['GET', '/api/nothing-here', undefined],
      ['GET', '/api/chats/chat_Unknown000000000000000001', undefined],
      ['POST', '/api/messages', '{"key":'],
      ['POST', '/api/messages', JSON.stringify({ key: 'short', chat_id: avery.id, body: 'x' })],
    ] as const) {
      const res = await route(method, path, { headers: ORIGIN, body });
      const data = await res.json();
      expect(envelope(data), `${method} ${path}: ${ajv.errorsText(envelope.errors)}`).toBe(true);
      expect(data.error.status).toBe(res.status);
    }
  });
});
