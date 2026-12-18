/**
 * kit/vectors/ingest.json: golden cases for the event pipeline
 * (lib/events/ingest.ts and reducer.ts) with the store clock fixed. Each case
 * starts from table rows (kit/schema.sql), takes one raw event, and expects
 * the result, the change_log rows, the live patches the browser would get,
 * and the network calls the pipeline made.
 */
import { openDatabase } from '@/lib/store/db';
import { Store } from '@/lib/store/queries';
import { Bus, type BusEvent } from '@/lib/events/bus';
import { BackendError } from '@/lib/backend/errors';
import { ingestRaw, type IngestDeps } from '@/lib/events/ingest';
import { messageFromRemote } from '@/lib/events/map';
import { patchFor } from '@/lib/live';
import type { Runtime } from '@/lib/runtime';
import type { RemoteChat, RemoteLine, RemoteMessage } from '@/lib/backend/types';
import type { CapabilityState } from '@/lib/view';
import { wellFormed } from './text';

export const TABLES = ['events_seen', 'inbox_events', 'lines', 'attention', 'chats', 'chat_keys', 'contacts', 'messages', 'reactions', 'pending_sends', 'sync_state', 'change_log', 'archived_files'];

type Rows = Record<string, Record<string, unknown>[]>;

export interface IngestCase {
  name: string;
  now: string;
  store: Rows;
  /** What GET /v1/chats/{id} and GET /v1/messages/{id} answer during the case; an id not listed answers 404. */
  remote: { chats: Record<string, RemoteChat>; messages: Record<string, RemoteMessage>; /** Message ids whose read fails with a 503. */ fails?: string[] };
  /** The body exactly as delivered (a JSON text, or anything else for a rejected body). */
  event: string;
  expect: {
    result: string;
    change_log: { seq: number; kind: string; entity_id: string; at: string }[];
    patches: unknown[];
    calls: { refresh_lines: number; refresh_attention: number; get_chat: string[]; get_message: string[] };
    events_seen: Record<string, unknown>[];
    inbox_events: Record<string, unknown>[];
  };
}

const LINE = 'line_KitIngest00000000000000001';
const OTHER_LINE = 'line_KitIngest00000000000000009';
const CHAT = 'chat_KitIngest00000000000000001';
const NEW_CHAT = 'chat_KitIngest00000000000000003';
const GROUP = 'chat_KitIngest00000000000000002';
const NOW = '2026-12-01T10:00:10.000Z';
const T = (s: number) => `2026-12-01T10:00:${String(s).padStart(2, '0')}.000Z`;

const line = (extra: Partial<RemoteLine> = {}): RemoteLine => ({
  id: LINE, phone_number: '+12025550100', billing_tier: 'rental_iphone', byod: false, shared: false, test_line: false, inbound_only: false,
  capabilities: ['imessage', 'sms'], status: 'active', cancel_at: null, pending_variant: null, metadata: null, health_score: null, created_at: '2026-11-01T00:00:00.000Z', ...extra,
});
const chat = (extra: Partial<RemoteChat> = {}): RemoteChat => ({
  id: CHAT, line_id: LINE, contact_handle: '+12025550110', is_group: false, member_count: null, outbound_number: null, last_message_at: T(0),
  health: { status: 'healthy', reason: null, unanswered_outbound: 0, last_inbound_at: null, last_outbound_at: T(0) }, ...extra,
});
/** A chat's health as iSnap sends it: `rule` is not in the view's ChatHealth, so no patch may carry it (P-63). */
const sentHealth = { status: 'healthy', reason: null, rule: 'chat-health/1', unanswered_outbound: 0, last_inbound_at: T(4), last_outbound_at: null } as RemoteChat['health'];
const msg = (id: string, extra: Partial<RemoteMessage> = {}): RemoteMessage => ({
  id, line_id: LINE, direction: 'outbound', kind: 'message', to: '+12025550110', from: '+12025550100', body: 'See you at 3', channel: 'auto', service: null,
  status: 'queued', reply_to_message_id: null, metadata: { inbox_send_id: 'kit-ingest-key-0001' }, attachments: [], reactions: [], scheduled_for: null, schedule_reason: null,
  created_at: T(0), queued_at: T(0), sent_at: null, delivered_at: null, read_at: null, failed_at: null, cancelled_at: null, error_code: null, error_message: null, ...extra,
});
const inbound = (id: string, extra: Partial<RemoteMessage> = {}) =>
  msg(id, { direction: 'inbound', to: '+12025550100', from: '+12025550110', body: 'Running late', service: 'iMessage', status: 'delivered', metadata: null, queued_at: null, delivered_at: T(4), created_at: T(4), ...extra });
const env = (id: string, type: string, data: Record<string, unknown>) =>
  JSON.stringify({ event_id: id, event_type: type, api_version: 'v1', created_at: T(5), trace_id: '0123456789abcdef0123456789abcdef', data: { metadata: null, line_metadata: null, ...data } });

/** A line's protection as iSnap sends it (the public schema LineProtection). */
const normal = { state: 'normal', since: null, reason: null, detail: null, still_sending: 'all' };
const paused = { state: 'paused', since: '2026-12-01T10:00:04.000Z', reason: 'reply_rate_drop', detail: null, still_sending: 'replies_only' };
const protectionChanged = (from: typeof normal | typeof paused, to: typeof normal | typeof paused, changed_at: string) => ({ line: { ...line(), protection: to }, from: from.state, to: to.state, protection: to, changed_at });

const OURS = 'msg_KitIngest00000000000000001';
const OURS_SENT = 'msg_KitIngest00000000000000002';
const IN = 'msg_KitIngest00000000000000011';
const DEVICE = 'msg_KitIngest00000000000000021';
/** A message typed on the device, with the text of ours. */
const device = (id: string) => env(id, 'message.sent', { message: msg(DEVICE, { status: 'sent', sent_at: T(2), service: 'iMessage', metadata: null }), chat_id: CHAT, origin: 'device' });

interface Setup {
  lines?: RemoteLine[];
  chats?: RemoteChat[];
  messages?: { m: RemoteMessage; chat_id?: string | null }[];
  contacts?: [string, string][];
  ownedSince?: string;
  seen?: string[];
  reactions?: { parent: string; type: string; direction: 'inbound' | 'outbound'; handle: string | null; reaction_id: string | null }[];
  deferred?: { event_id: string; body: string; waits_for: string }[];
  unread?: Record<string, number>;
  /** Device features an earlier event or health read left on the line. */
  features?: Record<string, CapabilityState>;
  /** The state an earlier line.protection_changed left on the line. */
  protection?: { value: Record<string, unknown>; changed_at: string };
}

function build(store: Store, s: Setup): void {
  store.saveLineList(s.lines ?? [line()]);
  if (s.ownedSince) store.setOwnedSince(LINE, s.ownedSince);
  for (const c of s.chats ?? [chat()]) store.upsertChat(c);
  for (const { m, chat_id } of s.messages ?? []) store.putMessage(messageFromRemote(m, chat_id ?? null));
  for (const [handle, name] of s.contacts ?? []) store.setContactName(LINE, handle, name);
  for (const id of s.seen ?? []) store.markSeen(id, 'message.received', T(1));
  for (const r of s.reactions ?? []) store.upsertReaction(r.parent, { type: r.type as 'love', emoji: null, direction: r.direction, handle: r.handle, at: T(2) }, r.reaction_id);
  for (const d of s.deferred ?? []) store.keepEvent(d.event_id, d.body, d.waits_for);
  for (const [chatId, n] of Object.entries(s.unread ?? {})) for (let i = 0; i < n; i += 1) store.incUnread(chatId);
  if (s.features) store.setLineCapabilities(LINE, s.features);
  if (s.protection) store.setLineProtection(LINE, s.protection.value, s.protection.changed_at);
}

function dump(store: Store, tables = TABLES): Rows {
  const out: Rows = {};
  for (const t of tables) {
    const rows = store.db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[];
    if (rows.length) out[t] = rows;
  }
  return out;
}

/** Loads table rows into a fresh store (the way a version under test would). */
export function load(store: Store, rows: Rows): void {
  for (const [table, list] of Object.entries(rows)) {
    for (const row of list) {
      const cols = Object.keys(row);
      store.db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => row[c] as never));
    }
  }
}

/** Runs one case against the reference pipeline. */
export async function runIngest(c: Pick<IngestCase, 'now' | 'store' | 'remote' | 'event'>): Promise<IngestCase['expect']> {
  const store = new Store(openDatabase(null), () => Date.parse(c.now));
  load(store, c.store);
  const bus = new Bus();
  const rt = { store } as unknown as Runtime;
  const patches: unknown[] = [];
  bus.subscribe((e: BusEvent) => {
    if (e.type === 'change') patches.push({ seq: e.seq, patch: patchFor(rt, e.change) });
    else if (e.type === 'typing') patches.push({ seq: null, patch: { type: 'typing', chat_id: e.chatId, typing: e.typing, handle: e.handle } });
  });
  const calls = { refresh_lines: 0, refresh_attention: 0, get_chat: [] as string[], get_message: [] as string[] };
  const deps: IngestDeps = {
    store,
    bus,
    getChat: async (id) => (calls.get_chat.push(id), c.remote.chats[id] ?? null),
    getMessage: async (id) => {
      calls.get_message.push(id);
      if (c.remote.fails?.includes(id)) throw new BackendError({ status: 503, code: 'service_unavailable' });
      return c.remote.messages[id] ?? null;
    },
    refreshLines: async () => void (calls.refresh_lines += 1),
    refreshAttention: () => void (calls.refresh_attention += 1),
  };
  const result = await ingestRaw(c.event, deps);
  // refreshLines may also be requested after the transaction without being awaited.
  await new Promise((r) => setTimeout(r, 0));
  const after = dump(store, ['change_log', 'events_seen', 'inbox_events']);
  return {
    result,
    change_log: (after.change_log ?? []) as IngestCase['expect']['change_log'],
    patches: wellFormed(patches),
    calls,
    events_seen: after.events_seen ?? [],
    inbox_events: after.inbox_events ?? [],
  };
}

export async function ingestVectors() {
  const defs: { name: string; setup: Setup; event: string; remote?: Partial<IngestCase['remote']>; now?: string }[] = [
    { name: 'message.received in a known 1:1 chat: stored, counted unread, the name kept', setup: {}, event: env('evt_KitIngest0000000000000101', 'message.received', { message: inbound(IN), chat_id: CHAT, contact_name: 'Avery Example', received_at: T(4) }) },
    { name: 'message.received for a chat the store has not seen: the chat is fetched', setup: { chats: [] }, remote: { chats: { [NEW_CHAT]: chat({ id: NEW_CHAT, contact_handle: '+12025550111', last_message_at: T(4), health: sentHealth }) } }, event: env('evt_KitIngest0000000000000102', 'message.received', { message: inbound(IN, { from: '+12025550111' }), chat_id: NEW_CHAT, contact_name: 'Blake Sample', received_at: T(4) }) },
    { name: 'message.received in a group: the sender is named, no 1:1 placement for the member', setup: { chats: [chat({ id: GROUP, contact_handle: '+12025550113', is_group: true, member_count: 3, health: null })] }, event: env('evt_KitIngest0000000000000103', 'message.received', { message: inbound(IN, { from: '+12025550114' }), chat_id: GROUP, contact_name: 'Emery Mock', received_at: T(4) }) },
    { name: 'message.received again for a stored message: not counted twice', setup: { messages: [{ m: inbound(IN), chat_id: CHAT }], unread: { [CHAT]: 1 } }, event: env('evt_KitIngest0000000000000104', 'message.received', { message: inbound(IN), chat_id: CHAT, contact_name: null, received_at: T(4) }) },
    { name: 'a duplicate event_id is applied once', setup: { seen: ['evt_KitIngest0000000000000105'] }, event: env('evt_KitIngest0000000000000105', 'message.received', { message: inbound(IN), chat_id: CHAT, contact_name: 'Avery Example', received_at: T(4) }) },
    { name: 'message.sent for our queued message', setup: { messages: [{ m: msg(OURS), chat_id: CHAT }] }, event: env('evt_KitIngest0000000000000106', 'message.sent', { message: msg(OURS, { status: 'sent', sent_at: T(2), service: 'iMessage' }) }) },
    { name: 'message.delivered before message.sent', setup: { messages: [{ m: msg(OURS), chat_id: CHAT }] }, event: env('evt_KitIngest0000000000000107', 'message.delivered', { message: msg(OURS, { status: 'delivered', delivered_at: T(3), service: 'iMessage' }) }) },
    { name: 'message.read for our message', setup: { messages: [{ m: msg(OURS, { status: 'delivered', sent_at: T(2), delivered_at: T(3), service: 'iMessage' }), chat_id: CHAT }] }, event: env('evt_KitIngest0000000000000108', 'message.read', { message: msg(OURS, { status: 'read', sent_at: T(2), delivered_at: T(3), read_at: T(4), service: 'iMessage' }) }) },
    { name: 'message.read for an inbound message with chat_id: our own mark-read clears unread', setup: { messages: [{ m: inbound(IN), chat_id: CHAT }], unread: { [CHAT]: 2 } }, event: env('evt_KitIngest0000000000000109', 'message.read', { message: inbound(IN, { read_at: T(5) }), chat_id: CHAT }) },
    { name: 'message.failed with an error code', setup: { messages: [{ m: msg(OURS), chat_id: CHAT }] }, event: env('evt_KitIngest0000000000000110', 'message.failed', { message: msg(OURS, { status: 'failed', failed_at: T(3), error_code: 'no_terminal_ack', error_message: 'The device never reported an outcome.' }) }) },
    { name: 'message.fallback_triggered records the service and keeps the status', setup: { messages: [{ m: msg(OURS), chat_id: CHAT }] }, event: env('evt_KitIngest0000000000000111', 'message.fallback_triggered', { message: msg(OURS, { service: 'SMS' }), fallback_service: 'SMS', triggered_at: T(3) }) },
    { name: 'message.held records when the hold started', setup: { messages: [{ m: msg(OURS), chat_id: CHAT }] }, event: env('evt_KitIngest0000000000000112', 'message.held', { message: msg(OURS, { status: 'scheduled', schedule_reason: 'daily_limit', reason_detail: { used: 50, limit: 50, resets_at: T(59) } }), held_at: T(3) }) },
    { name: 'reaction.added: our tapback, with its reaction_id', setup: { messages: [{ m: inbound(IN), chat_id: CHAT }] }, event: env('evt_KitIngest0000000000000113', 'reaction.added', { parent_message_id: IN, reaction_id: 'rxn_KitIngest00000000000000001', reaction_type: 'love', reaction_emoji: null, line_id: LINE, direction: 'outbound', actor_handle: '+12025550100', added_at: T(4) }) },
    { name: 'reaction.received: the contact reacts to our message', setup: { messages: [{ m: msg(OURS_SENT, { status: 'delivered', sent_at: T(1), delivered_at: T(2), service: 'iMessage' }), chat_id: CHAT }] }, event: env('evt_KitIngest0000000000000114', 'reaction.received', { parent_message_id: OURS_SENT, reaction_id: 'rxn_KitIngest00000000000000002', reaction_type: 'like', reaction_emoji: null, line_id: LINE, direction: 'inbound', from_handle: '+12025550110', received_at: T(4) }) },
    { name: 'reaction.removed', setup: { messages: [{ m: inbound(IN), chat_id: CHAT }], reactions: [{ parent: IN, type: 'love', direction: 'outbound', handle: '+12025550100', reaction_id: 'rxn_KitIngest00000000000000001' }] }, event: env('evt_KitIngest0000000000000115', 'reaction.removed', { parent_message_id: IN, reaction_id: 'rxn_KitIngest00000000000000001', reaction_type: 'love', reaction_emoji: null, line_id: LINE, direction: 'outbound', actor_handle: '+12025550100', removed_at: T(5) }) },
    { name: 'typing_indicator.started: a typing patch with no id, nothing stored', setup: {}, event: env('evt_KitIngest0000000000000116', 'typing_indicator.started', { chat_id: CHAT, line_id: LINE, from_handle: '+12025550110', started_at: T(4) }) },
    { name: 'line.degraded: the line event is kept and attention refreshed', setup: {}, event: env('evt_KitIngest0000000000000117', 'line.degraded', { line_id: LINE, reason: 'device_features_degraded' }) },
    { name: 'line.quota_warning: the line and its quota change', setup: {}, event: env('evt_KitIngest0000000000000118', 'line.quota_warning', { line_id: LINE, bucket: 'messages', used: 480, limit: 600 }) },
    { name: 'line.capability_changed: device features', setup: { lines: [line({ byod: true, billing_tier: 'byod_imessage' })] }, event: env('evt_KitIngest0000000000000119', 'line.capability_changed', { line_id: LINE, runtime_capabilities: { reactions_out: 'degraded', reaction_remove_out: 'degraded', mark_read_out: 'degraded', effects: 'degraded', typing_out: 'degraded', lookup_probe: 'degraded', sms_fallback: 'active' } }) },
    { name: 'binding.released on a shared line', setup: { lines: [line({ shared: true, phone_number: '', billing_tier: 'shared_imessage' })], chats: [chat({ outbound_number: '+12025550190' })] }, event: env('evt_KitIngest0000000000000120', 'binding.released', { line_id: LINE, contact_handle: '+12025550110', outbound_number: '+12025550190', released_at: T(5), reason: 'inactivity' }) },
    { name: 'an unknown event type is acknowledged and ignored', setup: {}, event: env('evt_KitIngest0000000000000121', 'widget.created', { line_id: LINE, widget: { id: 'wdg_1' } }) },
    { name: 'trial.linked is ignored and none of its data is stored', setup: {}, event: env('evt_KitIngest0000000000000122', 'trial.linked', { pairing_code: 'KIT-0000-FAKE', line_id: LINE }) },
    { name: 'pre_order.fulfilled refreshes the lines', setup: {}, event: env('evt_KitIngest0000000000000123', 'pre_order.fulfilled', { pre_order_id: 'po_KitIngest0000000000000001' }) },
    { name: 'an event for a line outside the known set: one refresh, then out of scope', setup: {}, event: env('evt_KitIngest0000000000000124', 'message.received', { message: inbound(IN, { line_id: OTHER_LINE }), chat_id: CHAT, contact_name: null, received_at: T(4) }) },
    { name: 'owned_since: an older message.delivered of a previous owner is dropped', setup: { ownedSince: T(3), messages: [] }, event: env('evt_KitIngest0000000000000125', 'message.delivered', { message: msg(OURS, { status: 'delivered', created_at: T(1), queued_at: T(1), delivered_at: T(2), service: 'iMessage' }) }) },
    { name: 'owned_since: an older message.received is kept', setup: { ownedSince: T(9) }, event: env('evt_KitIngest0000000000000126', 'message.received', { message: inbound(IN), chat_id: CHAT, contact_name: 'Avery Example', received_at: T(4) }) },
    { name: 'a device copy of our sent message is dropped (getMessage answers 404)', setup: { messages: [{ m: msg(OURS_SENT, { status: 'sent', sent_at: T(1), service: 'iMessage' }), chat_id: CHAT }] }, event: env('evt_KitIngest0000000000000127', 'message.sent', { message: msg(DEVICE, { status: 'sent', sent_at: T(2), service: 'iMessage', metadata: null }), chat_id: CHAT, origin: 'device' }) },
    { name: 'a message typed on the device that is not a copy is stored with origin device', setup: { messages: [{ m: msg(OURS_SENT, { status: 'sent', sent_at: T(1), service: 'iMessage' }), chat_id: CHAT }] }, remote: { messages: { [DEVICE]: msg(DEVICE, { status: 'sent', sent_at: T(2), service: 'iMessage', metadata: null }) } }, event: env('evt_KitIngest0000000000000128', 'message.sent', { message: msg(DEVICE, { status: 'sent', sent_at: T(2), service: 'iMessage', metadata: null }), chat_id: CHAT, origin: 'device' }) },
    { name: 'a device message matching our queued message waits for it', setup: { messages: [{ m: msg(OURS), chat_id: CHAT }] }, event: env('evt_KitIngest0000000000000129', 'message.sent', { message: msg(DEVICE, { status: 'sent', sent_at: T(2), service: 'iMessage', metadata: null }), chat_id: CHAT, origin: 'device' }) },
    {
      name: 'our message becomes sent: the device message that waited for it is checked and dropped',
      setup: { messages: [{ m: msg(OURS), chat_id: CHAT }], deferred: [{ event_id: 'evt_KitIngest0000000000000129', body: env('evt_KitIngest0000000000000129', 'message.sent', { message: msg(DEVICE, { status: 'sent', sent_at: T(2), service: 'iMessage', metadata: null }), chat_id: CHAT, origin: 'device' }), waits_for: OURS }] },
      event: env('evt_KitIngest0000000000000130', 'message.sent', { message: msg(OURS, { status: 'sent', sent_at: T(3), service: 'iMessage' }) }),
    },
    {
      name: 'a device message whose match was cancelled is run again by the job: iSnap knows it, so it is stored',
      setup: { messages: [{ m: msg(OURS, { status: 'cancelled', cancelled_at: T(1) }), chat_id: CHAT }] },
      remote: { messages: { [DEVICE]: msg(DEVICE, { status: 'sent', sent_at: T(2), service: 'iMessage', metadata: null }) } },
      event: device('evt_KitIngest0000000000000137'),
    },
    {
      name: 'a device message iSnap could not be asked about (503): kept for the next job, neither stored nor dropped',
      setup: { messages: [{ m: msg(OURS_SENT, { status: 'sent', sent_at: T(1), service: 'iMessage' }), chat_id: CHAT }] },
      remote: { fails: [DEVICE] },
      event: device('evt_KitIngest0000000000000138'),
    },
    {
      name: 'the same for one that had waited for ours: it waits for no message any more',
      setup: { messages: [{ m: msg(OURS_SENT, { status: 'sent', sent_at: T(1), service: 'iMessage' }), chat_id: CHAT }], deferred: [{ event_id: 'evt_KitIngest0000000000000139', body: device('evt_KitIngest0000000000000139'), waits_for: OURS_SENT }] },
      remote: { fails: [DEVICE] },
      event: device('evt_KitIngest0000000000000139'),
    },
    {
      name: 'times in another valid form (an offset, no fraction) are stored in UTC with milliseconds',
      setup: {},
      event: env('evt_KitIngest0000000000000140', 'message.received', { message: inbound(IN, { created_at: '2026-12-01T12:00:04+02:00', delivered_at: '2026-12-01T10:00:04Z' }), chat_id: CHAT, contact_name: 'Avery Example', received_at: '2026-12-01T12:00:04+02:00' }).replace(`"created_at":"${T(5)}"`, '"created_at":"2026-12-01T10:00:05Z"'),
    },
    { name: 'owned_since is compared as a time: 12:00:01+02:00 is before 10:00:03Z', setup: { ownedSince: T(3) }, event: env('evt_KitIngest0000000000000141', 'message.delivered', { message: msg(OURS, { status: 'delivered', created_at: '2026-12-01T12:00:01+02:00', delivered_at: T(2), service: 'iMessage' }) }) },
    {
      name: 'a text and a name cut inside an emoji (half a surrogate pair) lose no message',
      setup: {},
      event: env('evt_KitIngest0000000000000142', 'message.received', { message: inbound(IN, { body: 'See you \ud83d' }), chat_id: CHAT, contact_name: '\ude00 Avery Example', received_at: T(4) }),
    },
    {
      name: 'a key named twice: the last one counts',
      setup: {},
      event: env('evt_KitIngest0000000000000143', 'message.received', { message: inbound(IN), chat_id: CHAT, contact_name: 'Avery Example', received_at: T(4) })
        .replace('"contact_name":', '"contact_name":"Someone Else","contact_name":')
        .replace('"body":', '"body":"Another text","body":'),
    },
    { name: 'a message event missing fields the reducer needs is ignored', setup: {}, event: env('evt_KitIngest0000000000000131', 'message.sent', { message: { id: OURS, line_id: LINE } }) },
    { name: 'a body that is not an event is rejected', setup: {}, event: '{"hello":"world"}' },
    {
      name: 'message.released: the message has no reason any more; data.schedule_reason is the hold it left',
      setup: { messages: [{ m: msg(OURS, { status: 'scheduled', scheduled_for: T(59), schedule_reason: 'daily_cold_contact_limit', reason_detail: { used: 15, limit: 15, resets_at: T(59) } }), chat_id: CHAT }] },
      event: env('evt_KitIngest0000000000000132', 'message.released', { message: msg(OURS, { status: 'queued', reason_detail: null }), schedule_reason: 'daily_cold_contact_limit', outcome: 'sent_to_device', held_at: T(1), released_at: T(5) }),
    },
    {
      name: 'line.capability_changed with no features: {} replaces the stored ones',
      setup: { lines: [line({ byod: true, billing_tier: 'byod_imessage' })], features: { send_text: 'degraded', reactions_out: 'disabled' } },
      event: env('evt_KitIngest0000000000000133', 'line.capability_changed', { line_id: LINE, runtime_capabilities: {} }),
    },
    { name: 'line.protection_changed: changed_at is served in UTC with milliseconds', setup: {}, event: env('evt_KitIngest0000000000000134', 'line.protection_changed', protectionChanged(normal, paused, '2026-12-01T10:00:04Z')) },
    {
      name: 'line.protection_changed with an earlier changed_at is not applied: compared as times, not as text',
      setup: { protection: { value: paused, changed_at: '2026-12-01T10:00:04.500Z' } },
      event: env('evt_KitIngest0000000000000135', 'line.protection_changed', protectionChanged(paused, normal, '2026-12-01T10:00:04Z')),
    },
    { name: 'line.phone_number_changed: the number is read from the line the event carries', setup: {}, event: env('evt_KitIngest0000000000000136', 'line.phone_number_changed', { line: line({ phone_number: '+12025550109' }), changed_at: T(4) }) },
  ];

  const cases: IngestCase[] = [];
  for (const d of defs) {
    const now = d.now ?? NOW;
    const store = new Store(openDatabase(null), () => Date.parse(now));
    build(store, d.setup);
    const c = { name: d.name, now, store: dump(store), remote: { chats: d.remote?.chats ?? {}, messages: d.remote?.messages ?? {}, ...(d.remote?.fails ? { fails: d.remote.fails } : {}) }, event: d.event };
    cases.push({ ...c, expect: await runIngest(c) });
  }
  return {
    note:
      'Golden cases for the event pipeline with the clock fixed at now. Load store into empty tables of kit/schema.sql (each row as given; JSON columns hold the shapes PORTING.md names), then process event exactly as delivered. remote lists what GET /v1/chats/{id} and GET /v1/messages/{id} answer (a fetched chat has the full iSnap health, rule included, and its patch only the fields of the ChatHealth view); any other id answers 404, and a message id listed in remote.fails answers 503 (a read that fails with anything but a 404). expect.result is the outcome (applied, duplicate, ignored, out_of_scope, dropped, deferred or rejected; deferred is an event kept in inbox_events to run again, with or without deferred_for: whoever runs a stored body deletes its row afterwards, except then); change_log the rows appended (seq from 1); patches what the browser live channel sends, in order (seq null: a frame with no id; a text cut inside an emoji (half a surrogate pair) is U+FFFD here: a version that keeps the half replaces it before it compares (PORTING.md P-55)); calls the line-list refreshes, attention refreshes, chat reads and message reads the pipeline made, counting the refreshes it asks for after its transaction (PORTING.md P-47 step 8): they are requested, not awaited, so let them start before reading the counts (the reference waits one turn of its event loop); events_seen and inbox_events the rows afterwards.',
    tables: TABLES,
    cases,
  };
}
