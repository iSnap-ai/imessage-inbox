import { describe, expect, it } from 'vitest';
import { IsnapBackend } from '@/lib/backend/isnap/backend';
import { ingestRaw } from '@/lib/events/ingest';
import { updateLine } from '@/lib/inbox';
import { LineSync, type Runtime } from '@/lib/runtime';
import { fakeIsnap, fail, ok, type Handler } from '../../kit/conformance/fake-isnap/index';
import { LINE, testDeps } from '../helpers/runtime';

/**
 * What the inbox knows of a line comes from the line list, the line's health
 * and the line events. Each source says the whole truth for its fields when
 * it is read, so a state an event left behind does not outlive the next read.
 */
const KEY = 'isnap_test_' + '0'.repeat(64);
const NORMAL = { state: 'normal', since: null, reason: null, detail: null, still_sending: 'all' };
const PAUSED = { state: 'paused', since: '2026-12-01T10:00:00.000Z', reason: 'reply_rate_drop', detail: null, still_sending: 'replies_only' };
const SCORE = { score: 34, band: 'medium', version: 1, computed_at: '2026-12-01T09:00:00.000Z', top_factors: [] };

type Json = Record<string, unknown>;

/** A live runtime on a fake iSnap whose line, health and PATCH answer the test sets. */
async function world(extra: Json = {}, handler: Handler = () => undefined) {
  const isnap = {
    line: {
      id: LINE, phone_number: '+12025550100', billing_tier: 'byod_imessage', byod: true, shared: false, test_line: false, inbound_only: false, capabilities: ['imessage', 'sms'],
      status: 'active', cancel_at: null, pending_variant: null, metadata: { crm_id: 'acct_1', installed_at: '2026-03-04' }, created_at: '2026-01-01T00:00:00.000Z',
      health_score: SCORE, protection: NORMAL, ...extra,
    } as Json,
    health: {
      line_id: LINE, byod: true, state: 'active', last_heartbeat_at: '2026-12-01T10:00:00.000Z', daily_quota_remaining: 40, apple_id_flagged: false, last_error: null, last_offline_at: null,
      bridge_version: '3.2.1', runtime_capabilities: { send_text: 'active' }, device_state: 'online', storage_free_bytes: 1, warnings: [],
    } as Json | null,
  };
  const { fetch, requests } = fakeIsnap([
    handler,
    (r) => {
      if (r.path === '/v1/lines/my') return ok({ lines: [isnap.line] });
      if (r.path === `/v1/lines/${LINE}/health`) return isnap.health ? ok(isnap.health) : fail(404, 'not_found');
      if (r.path === `/v1/lines/${LINE}` && r.method === 'PATCH') {
        // iSnap merges metadata; health_score is on the two line reads only.
        const merged = { ...(isnap.line.metadata as Json), ...(r.body as { metadata: Json }).metadata };
        isnap.line.metadata = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== null));
        const { health_score: _h, protection: _p, ...answer } = isnap.line;
        return ok(answer);
      }
      return undefined;
    },
  ]);
  const { store, deps } = testDeps();
  const backend = new IsnapBackend({ apiKey: KEY, baseUrl: 'http://127.0.0.1:9', events: 'stream', feedPollSeconds: 300, lineIds: [] }, { fetch });
  const rt = { env: { lineIds: [] }, store, backend, pausedUntil: 0, publish: () => undefined } as unknown as Runtime;
  const lines = new LineSync(() => rt);
  await lines.refresh(true);
  let n = 0;
  const event = (event_type: string, data: Json, created_at = '2026-12-01T10:00:05.000Z') =>
    ingestRaw(JSON.stringify({ api_version: 'v1', event_id: `evt_Line${String((n += 1)).padStart(21, '0')}`, event_type, created_at, trace_id: 't', data }), deps);
  return { isnap, requests, store, rt, lines, event, view: () => store.lineView(LINE)! };
}

describe('saving a label', () => {
  it('sends only the label key, and null to remove it', async () => {
    const { rt, requests, view } = await world();
    const sent = () => requests.filter((r) => r.method === 'PATCH').map((r) => r.body);
    await updateLine(rt, LINE, { label: ' Front desk ' });
    expect(view().label).toBe('Front desk');
    await updateLine(rt, LINE, { label: '' });
    expect(sent()).toEqual([{ metadata: { inbox_label: 'Front desk' } }, { metadata: { inbox_label: null } }]);
    expect(view().label).toBeNull();
  });

  it('keeps the score and the protection, which the answer leaves out', async () => {
    const { rt, view } = await world({ protection: PAUSED });
    expect(view().protection?.state).toBe('paused');
    await updateLine(rt, LINE, { label: 'Front desk' });
    expect(view()).toMatchObject({ label: 'Front desk', health_score: { score: 34, band: 'medium' }, protection: { state: 'paused', still_sending: 'replies_only' } });
  });
});

describe('protection: the list and line.protection_changed', () => {
  const changed = (protection: Json, changed_at: string) => ['line.protection_changed', { line: { id: LINE, protection }, from: 'normal', to: protection.state, protection, changed_at }] as const;

  it('the next list replaces the state an event left', async () => {
    const { event, lines, view } = await world();
    await event(...changed(PAUSED, '2026-12-01T10:00:04.000Z'));
    expect(view().protection).toEqual({ state: 'paused', reason: 'reply_rate_drop', still_sending: 'replies_only', changed_at: '2026-12-01T10:00:04.000Z' });
    await lines.refresh(true); // the event that said normal was missed
    expect(view().protection?.state).toBe('normal');
  });

  it('an event that arrives while the list is being read wins over it', async () => {
    let during: (() => Promise<unknown>) | null = null;
    const w = await world({}, async (r) => {
      if (r.path === '/v1/lines/my' && during) await during();
      return undefined;
    });
    during = () => w.event(...changed(PAUSED, '2026-12-01T10:00:04.000Z'));
    await w.lines.refresh(true);
    expect(w.view().protection?.state).toBe('paused');
  });

  it('a list that has no protection changes nothing', async () => {
    const { isnap, event, lines, view } = await world();
    await event(...changed(PAUSED, '2026-12-01T10:00:04.000Z'));
    delete isnap.line.protection;
    await lines.refresh(true);
    expect(view().protection?.state).toBe('paused');
  });

  it('a list that has no protection keeps the state of an earlier list too', async () => {
    const { isnap, lines, view } = await world({ protection: PAUSED });
    expect(view().protection).toMatchObject({ state: 'paused', changed_at: null });
    for (const missing of [undefined, null]) {
      isnap.line.protection = missing; // undefined: the key is not sent
      await lines.refresh(true);
      expect(view().protection).toEqual({ state: 'paused', reason: 'reply_rate_drop', still_sending: 'replies_only', changed_at: null });
    }
  });

  it('still applies events in the order of changed_at after a list', async () => {
    const { event, lines, view } = await world();
    await event(...changed(PAUSED, '2026-12-01T10:00:04.000Z'));
    await lines.refresh(true);
    await event(...changed({ ...PAUSED, state: 'down' }, '2026-12-01T10:00:03.000Z')); // late, and older
    expect(view().protection?.state).toBe('normal');
    await event(...changed({ ...PAUSED, state: 'slowed' }, '2026-12-01T10:00:09.000Z'));
    expect(view().protection?.state).toBe('slowed');
  });

  it('orders and serves changed_at in milliseconds, whatever its form', async () => {
    const { event, view } = await world();
    await event(...changed(PAUSED, '2026-12-01T10:00:04.900Z'));
    await event(...changed({ ...PAUSED, state: 'down' }, '2026-12-01T10:00:04Z')); // earlier, though it sorts later as text
    expect(view().protection).toMatchObject({ state: 'paused', changed_at: '2026-12-01T10:00:04.900Z' });
    await event(...changed({ ...PAUSED, state: 'slowed' }, '2026-12-01T12:00:05+02:00'));
    expect(view().protection).toMatchObject({ state: 'slowed', changed_at: '2026-12-01T10:00:05.000Z' });
  });
});

describe('line health', () => {
  it('a health read replaces the state and the flag an event left', async () => {
    const { isnap, event, lines, view } = await world();
    await event('line.offline', { line_id: LINE });
    await event('line.apple_id_flagged', { line_id: LINE });
    expect(view()).toMatchObject({ apple_id_flagged: true });
    isnap.health = { ...isnap.health, state: 'offline', apple_id_flagged: true };
    await lines.refresh(true);
    expect(view()).toMatchObject({ apple_id_flagged: true, last_line_event: 'line.offline' });
    isnap.health = { ...isnap.health, state: 'active', apple_id_flagged: false }; // line.connected was missed
    await lines.refresh(true);
    expect(view()).toMatchObject({ apple_id_flagged: false, last_line_event: null });
  });

  it('a failed health read changes nothing, and line.connected stays', async () => {
    const { isnap, event, lines, view } = await world();
    await event('line.connected', { line: { id: LINE } });
    await lines.refresh(true);
    expect(view().last_line_event).toBe('line.connected');
    await event('line.offline', { line_id: LINE });
    isnap.health = null;
    await lines.refresh(true);
    expect(view().last_line_event).toBe('line.offline');
  });

  it('an event that arrives while the health is being read wins over it', async () => {
    let during: (() => Promise<unknown>) | null = null;
    const w = await world({}, async (r) => {
      if (r.path.endsWith('/health') && during) await during();
      return undefined;
    });
    during = () => w.event('line.offline', { line_id: LINE });
    await w.lines.refresh(true);
    expect(w.view().last_line_event).toBe('line.offline');
  });
});

describe('the health of a line that is not BYOD', () => {
  const RENTED = { billing_tier: 'rental_iphone', byod: false };
  const active = { line_id: LINE, byod: false, state: 'active' };
  const reads = (w: { requests: { path: string }[] }) => w.requests.filter((r) => r.path.endsWith('/health')).length;

  it('is read only while its last event is a problem, and active ends it', async () => {
    const w = await world(RENTED);
    w.isnap.health = active;
    await w.lines.refresh(true);
    await w.event('line.connected', { line: { id: LINE } });
    await w.lines.refresh(true);
    expect(reads(w)).toBe(0); // a healthy rented line costs no call

    for (const type of ['line.offline', 'line.degraded', 'line.disconnected']) {
      const before = reads(w);
      await w.event(type, { line_id: LINE });
      expect(w.view().last_line_event).toBe(type);
      await w.lines.refresh(true); // line.connected was missed
      expect(w.view().last_line_event).toBeNull();
      await w.lines.refresh(true);
      expect(reads(w)).toBe(before + 1);
    }
  });

  it('offline stays offline', async () => {
    const w = await world(RENTED);
    w.isnap.health = { ...active, state: 'offline' };
    await w.event('line.offline', { line_id: LINE });
    await w.lines.refresh(true);
    expect(w.view().last_line_event).toBe('line.offline');
  });

  it.each([
    ['403 rental_health_not_exposed', () => fail(403, 'rental_health_not_exposed')],
    ['a 404', () => fail(404, 'not_found')],
    ['an answer with no state', () => ok({ line_id: LINE, byod: false })],
  ])('%s keeps the state, is no error, and is read once per refresh', async (_name, answer) => {
    const w = await world(RENTED, (r) => (r.path.endsWith('/health') ? answer() : undefined));
    await w.event('line.offline', { line_id: LINE });
    await expect(w.lines.refresh(true)).resolves.toBeUndefined();
    expect(w.view().last_line_event).toBe('line.offline');
    expect(reads(w)).toBe(1);
  });

  it('an event that arrives while it is being read wins over it', async () => {
    let during: (() => Promise<unknown>) | null = null;
    const w = await world(RENTED, async (r) => {
      if (r.path.endsWith('/health') && during) await during();
      return undefined;
    });
    w.isnap.health = active;
    await w.event('line.offline', { line_id: LINE });
    during = () => w.event('line.disconnected', { line: { id: LINE } }, '2026-12-01T10:00:06.000Z');
    await w.lines.refresh(true);
    expect(w.view().last_line_event).toBe('line.disconnected');
  });

  it('is not read while the jobs are paused (P-55)', async () => {
    const w = await world(RENTED);
    await w.event('line.offline', { line_id: LINE });
    w.rt.pausedUntil = Date.now() + 60_000;
    await w.lines.refresh(true);
    expect(reads(w)).toBe(0);
  });
});

describe('line.phone_number_changed', () => {
  it('takes the number of the line it carries', async () => {
    const { event, view } = await world();
    await event('line.phone_number_changed', { line: { id: LINE, phone_number: '+12025550109' }, changed_at: '2026-12-01T10:00:04Z' });
    expect(view().phone_number).toBe('+12025550109');
  });
});
