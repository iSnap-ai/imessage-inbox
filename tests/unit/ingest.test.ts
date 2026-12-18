import { describe, expect, it } from 'vitest';
import { ingestRaw } from '@/lib/events/ingest';
import { CHAT, GROUP, LINE, LINE2, chat, envelope, line, message, raw, testDeps } from '../helpers/runtime';

function withLine(extra: Parameters<typeof testDeps>[0] = {}) {
  const t = testDeps(extra);
  t.store.saveLineList([line(LINE)]);
  return t;
}

describe('ingest: deduplication on event_id (P-47)', () => {
  it('applies a duplicate once, even with its JSON keys reordered', async () => {
    const { store, deps } = withLine({ getChat: async () => chat() });
    const m = message({ direction: 'inbound', from: '+12025550110', to: '+12025550100', status: 'delivered' });
    const env = envelope('message.received', { message: m, chat_id: CHAT, contact_name: 'Avery Example', received_at: m.created_at });
    const reordered = JSON.stringify({ data: env.data, trace_id: env.trace_id, created_at: env.created_at, api_version: 'v1', event_type: env.event_type, event_id: env.event_id });
    expect(await ingestRaw(raw(env), deps)).toBe('applied');
    expect(await ingestRaw(reordered, deps)).toBe('duplicate');
    expect(store.unread(CHAT)).toBe(1);
  });

  it('acknowledges and ignores unknown families and types', async () => {
    const { deps, store } = withLine();
    expect(await ingestRaw(raw(envelope('spaceship.launched', { line_id: LINE })), deps)).toBe('ignored');
    expect(await ingestRaw(raw(envelope('message.teleported', { message: message({}) })), deps)).toBe('applied');
    expect(await ingestRaw(raw(envelope('webhook.test', {})), deps)).toBe('ignored');
    // trial.linked carries a secret pairing code: nothing of it is stored.
    expect(await ingestRaw(raw(envelope('trial.linked', { token: 'secret-pairing-code' })), deps)).toBe('ignored');
    expect(JSON.stringify(store.db.prepare('SELECT * FROM messages').all())).not.toContain('secret-pairing-code');
  });

  it('rejects a body the SDK parser refuses', async () => {
    const { deps } = withLine();
    const env = envelope('message.sent', { message: message({}) }) as Record<string, unknown>;
    delete env.api_version;
    expect(await ingestRaw(JSON.stringify(env), deps)).toBe('rejected');
  });
});

describe('ingest: scope filter', () => {
  it('finds the line in data.line_id, data.message.line_id and data.line.id', async () => {
    const { deps, store } = withLine();
    expect(await ingestRaw(raw(envelope('line.offline', { line_id: LINE })), deps)).toBe('applied');
    expect(await ingestRaw(raw(envelope('message.queued', { message: message({}) })), deps)).toBe('applied');
    expect(await ingestRaw(raw(envelope('line.terminated', { line: { id: LINE }, origin: 'customer' })), deps)).toBe('applied');
    expect(store.lineView(LINE)?.ended).toBe(true);
    expect(await ingestRaw(raw(envelope('line.protection_changed', { line: { id: LINE, protection: { state: 'slowed', reason: 'low_reply_rate', still_sending: 'replies' } }, changed_at: '2026-12-01T10:00:00Z' })), deps)).toBe('applied');
    expect(store.lineView(LINE)?.protection?.state).toBe('slowed');
  });

  it('still applies events of a line that left listMine()', async () => {
    const { deps, store } = withLine();
    store.saveLineList([]); // suspended, or cancelled by line.terminated
    expect(store.lineView(LINE)?.in_list).toBe(false);
    expect(await ingestRaw(raw(envelope('message.sent', { message: message({ status: 'sent', sent_at: '2026-12-01T10:00:01Z' }) })), deps)).toBe('applied');
  });

  it('refreshes listMine() once for an unknown line, then drops', async () => {
    const t = withLine();
    expect(await ingestRaw(raw(envelope('message.queued', { message: message({ line_id: LINE2 }) })), t.deps)).toBe('out_of_scope');
    expect(t.calls.refreshLines).toBe(1);
  });

  it('applies an event for a line the refresh brings in', async () => {
    const t = withLine();
    t.deps.refreshLines = async () => void t.store.saveLineList([line(LINE), line(LINE2)]);
    expect(await ingestRaw(raw(envelope('message.queued', { message: message({ line_id: LINE2 }) })), t.deps)).toBe('applied');
  });
});

describe('ingest: owned_since (P-47)', () => {
  it('drops a previous owner\'s message events but keeps received and device-typed ones', async () => {
    const { deps, store } = withLine({ getChat: async () => chat() });
    store.setOwnedSince(LINE, '2026-11-15T00:00:00Z');
    const old = message({ created_at: '2026-11-01T00:00:00Z', status: 'sent' });
    expect(await ingestRaw(raw(envelope('message.sent', { message: old })), deps)).toBe('dropped');
    expect(await ingestRaw(raw(envelope('message.read', { message: { ...old, status: 'read' } })), deps)).toBe('dropped');
    expect(store.storedMessage(old.id)).toBeNull();
    const received = message({ direction: 'inbound', from: '+12025550110', status: 'delivered', created_at: '2026-11-01T00:00:00Z' });
    expect(await ingestRaw(raw(envelope('message.received', { message: received, chat_id: CHAT })), deps)).toBe('applied');
    const device = message({ status: 'delivered', created_at: '2026-11-01T00:00:00Z', body: 'typed on the phone' });
    expect(await ingestRaw(raw(envelope('message.sent', { message: device, chat_id: CHAT, origin: 'device' })), deps)).toBe('applied');
  });

  it('drops reactions whose parent is not stored', async () => {
    const { deps, store } = withLine();
    store.setOwnedSince(LINE, '2026-11-15T00:00:00Z');
    const data = { parent_message_id: 'msg_Unknown000000000000000001', reaction_id: 'rxn_1', reaction_type: 'like', reaction_emoji: null, line_id: LINE, direction: 'inbound', from_handle: '+12025550110' };
    expect(await ingestRaw(raw(envelope('reaction.received', data)), deps)).toBe('dropped');
  });
});

describe('ingest: messages typed on the device (P-49)', () => {
  async function setup(oursStatus: 'queued' | 'sent') {
    const t = withLine({ getChat: async () => chat() });
    t.store.upsertChat(chat());
    const ours = message({ body: 'See you at 3', status: oursStatus, sent_at: oursStatus === 'sent' ? '2026-12-01T10:00:01Z' : null });
    await ingestRaw(raw(envelope(oursStatus === 'sent' ? 'message.sent' : 'message.queued', { message: ours })), t.deps);
    const device = message({ body: 'See you at 3', status: 'delivered', queued_at: null });
    return { ...t, ours, device };
  }

  it('drops a copy (404) right away when ours is already sent', async () => {
    const t = await setup('sent');
    expect(await ingestRaw(raw(envelope('message.sent', { message: t.device, chat_id: CHAT, origin: 'device' })), t.deps)).toBe('applied');
    expect(t.calls.getMessage).toEqual([t.device.id]);
    expect(t.store.storedMessage(t.device.id)).toBeNull();
  });

  it('waits until ours is sent, then checks and drops the copy', async () => {
    const t = await setup('queued');
    expect(await ingestRaw(raw(envelope('message.sent', { message: t.device, chat_id: CHAT, origin: 'device' })), t.deps)).toBe('deferred');
    expect(t.calls.getMessage).toEqual([]);
    await ingestRaw(raw(envelope('message.sent', { message: { ...t.ours, status: 'sent', sent_at: '2026-12-01T10:00:09Z' } })), t.deps);
    expect(t.calls.getMessage).toEqual([t.device.id]);
    expect(t.store.storedMessage(t.device.id)).toBeNull();
  });

  it('keeps the device message when getMessage finds it', async () => {
    const t = await setup('sent');
    t.deps.getMessage = async () => t.device;
    await ingestRaw(raw(envelope('message.sent', { message: t.device, chat_id: CHAT, origin: 'device' })), t.deps);
    expect(t.store.storedMessage(t.device.id)?.origin).toBe('device');
  });
});

describe('a hold ends', () => {
  const held = { status: 'scheduled', schedule_reason: 'daily_cold_contact_limit', reason_detail: { used: 15, limit: 15, resets_at: '2026-12-01T18:00:00.000Z' }, scheduled_for: '2026-12-01T18:00:00.000Z' };
  // data.schedule_reason of message.released is the hold the message has left.
  const released = (outcome: string) => ({ schedule_reason: 'daily_cold_contact_limit', outcome, held_at: '2026-12-01T10:01:00.000Z', released_at: '2026-12-01T11:00:00.000Z' });
  const off = { schedule_reason: null, reason_detail: null, scheduled_for: null };

  it.each([
    ['sent_to_device', { status: 'queued' }],
    ['cancelled', { status: 'cancelled', cancelled_at: '2026-12-01T11:00:00.000Z' }],
  ])('message.released (%s) leaves no reason and no numbers', async (outcome, state) => {
    const { deps, store } = withLine();
    const m = message(held);
    await ingestRaw(raw(envelope('message.scheduled', { message: m, schedule_reason: held.schedule_reason })), deps);
    expect(store.messageView(m.id)).toMatchObject({ schedule_reason: 'daily_cold_contact_limit', reason_detail: { used: 15 } });
    await ingestRaw(raw(envelope('message.released', { message: { ...m, ...off, ...state }, ...released(outcome) })), deps);
    expect(store.messageView(m.id)).toMatchObject({ status: state.status, schedule_reason: null, reason_detail: null });
  });

  it('data.schedule_reason stands in for a message without the key, except on message.released', async () => {
    const { deps, store } = withLine();
    const { schedule_reason: _r, ...bare } = message(held);
    await ingestRaw(raw(envelope('message.scheduled', { message: bare, schedule_reason: 'quiet_hours' })), deps);
    expect(store.messageView(bare.id)?.schedule_reason).toBe('quiet_hours');
    await ingestRaw(raw(envelope('message.released', { message: { ...bare, status: 'queued', reason_detail: null }, ...released('sent_to_device') })), deps);
    expect(store.messageView(bare.id)?.schedule_reason).toBeNull();
  });
});

describe('reducer', () => {
  it('never writes chat_keys for a group member', async () => {
    const { deps, store } = withLine({ getChat: async () => chat({ id: GROUP, is_group: true, member_count: 3, contact_handle: '+12025550113' }) });
    const m = message({ direction: 'inbound', from: '+12025550114', status: 'delivered' });
    await ingestRaw(raw(envelope('message.received', { message: m, chat_id: GROUP, contact_name: 'Emery Mock' })), deps);
    expect(store.chatIdFor(LINE, '+12025550114')).toBeNull();
    expect(store.thread(GROUP).items.map((x) => x.id)).toEqual([m.id]);
  });

  it('writes chat_keys for a 1:1 chat and stores the contact name', async () => {
    const { deps, store } = withLine({ getChat: async () => chat() });
    const m = message({ direction: 'inbound', from: '(202) 555-0110', status: 'delivered' });
    await ingestRaw(raw(envelope('message.received', { message: m, chat_id: CHAT, contact_name: 'Avery Example' })), deps);
    expect(store.chatIdFor(LINE, '+12025550110')).toBe(CHAT);
    expect(store.chatView(CHAT)?.contact_name).toBe('Avery Example');
  });

  it('message.fallback_triggered never sets sent on its own', async () => {
    const { deps, store } = withLine();
    const m = message({});
    await ingestRaw(raw(envelope('message.queued', { message: m })), deps);
    await ingestRaw(raw(envelope('message.fallback_triggered', { message: { ...m, status: 'sent', service: 'SMS', sent_at: '2026-12-01T10:00:02Z' }, fallback_service: 'SMS', triggered_at: '2026-12-01T10:00:02Z' })), deps);
    const stored = store.storedMessage(m.id)!;
    expect(stored.status).toBe('queued');
    expect(stored.fallback?.service).toBe('SMS');
  });

  it('an inbound message.read with chat_id is our own mark-read: unread goes to 0', async () => {
    const { deps, store } = withLine({ getChat: async () => chat() });
    const m = message({ direction: 'inbound', from: '+12025550110', status: 'delivered' });
    await ingestRaw(raw(envelope('message.received', { message: m, chat_id: CHAT })), deps);
    expect(store.unread(CHAT)).toBe(1);
    await ingestRaw(raw(envelope('message.read', { message: { ...m, read_at: '2026-12-01T10:05:00Z' }, chat_id: CHAT })), deps);
    expect(store.unread(CHAT)).toBe(0);
  });

  it('reactions: added replaces by line, received and removed by author', async () => {
    const { deps, store } = withLine();
    const m = message({ status: 'sent', service: 'iMessage' });
    await ingestRaw(raw(envelope('message.sent', { message: m })), deps);
    const base = { parent_message_id: m.id, line_id: LINE, reaction_emoji: null };
    await ingestRaw(raw(envelope('reaction.added', { ...base, reaction_id: 'rxn_A', reaction_type: 'love', direction: 'outbound', actor_handle: '+12025550100' })), deps);
    await ingestRaw(raw(envelope('reaction.added', { ...base, reaction_id: 'rxn_A', reaction_type: 'laugh', direction: 'outbound', actor_handle: '+12025550100' })), deps);
    await ingestRaw(raw(envelope('reaction.received', { ...base, reaction_id: 'rxn_B', reaction_type: 'like', direction: 'inbound', from_handle: '+12025550110' })), deps);
    expect(store.reactionsFor(m.id).map((r) => r.type).sort()).toEqual(['laugh', 'like']);
    await ingestRaw(raw(envelope('reaction.removed', { ...base, reaction_id: 'rxn_A', reaction_type: 'laugh', direction: 'outbound', actor_handle: '+12025550100' })), deps);
    expect(store.reactionsFor(m.id).map((r) => r.type)).toEqual(['like']);
  });

  it('typing events are published, not stored', async () => {
    const { deps, bus } = withLine();
    const seen: unknown[] = [];
    bus.subscribe((e) => void (e.type === 'typing' && seen.push(e)));
    await ingestRaw(raw(envelope('typing_indicator.started', { chat_id: CHAT, line_id: LINE, from_handle: '+12025550112', started_at: '2026-12-01T10:00:00Z' })), deps);
    expect(seen).toEqual([{ type: 'typing', chatId: CHAT, typing: true, handle: '+12025550112' }]);
  });

  it('line events update the status, capabilities and flags', async () => {
    const { deps, store } = withLine();
    await ingestRaw(raw(envelope('line.capability_changed', { line_id: LINE, runtime_capabilities: { reactions_out: 'degraded' } })), deps);
    await ingestRaw(raw(envelope('line.apple_id_flagged', { line_id: LINE })), deps);
    const l = store.lineView(LINE)!;
    expect(l.runtime_capabilities?.reactions_out).toBe('degraded');
    expect(l.apple_id_flagged).toBe(true);
  });

  it('binding.released marks the shared-line chat (any reason)', async () => {
    const { deps, store } = withLine();
    store.upsertChat(chat());
    await ingestRaw(raw(envelope('binding.released', { line_id: LINE, contact_handle: '+12025550110', outbound_number: '+12025550190', released_at: '2026-12-01T11:00:00Z', reason: 'some_new_reason' })), deps);
    expect(store.chatView(CHAT)?.binding_released_at).toBe('2026-12-01T11:00:00.000Z');
  });
});
