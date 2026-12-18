import 'server-only';
import type { Store } from '@/lib/store/queries';
import type { RemoteChat } from '@/lib/backend/types';
import type { CapabilityState, MessageView, ReactionView } from '@/lib/view';
import { messageFromRemote } from './map';
import { mergeMessage } from './status';
import { isObj, lineIdOf, messageData, obj, reactionData, str, typingData, type EventLike } from './parse';
import { normalizeHandle } from '@/lib/phone';
import { isoMs, stamp } from '@/lib/timestamps';
import type { BusChange } from './bus';

/**
 * The reducer (spec §4.6.2): applies one event to the store. It runs inside
 * the ingest transaction, so it is synchronous; anything that needs the
 * network (a chat lookup, the device-copy check, a listMine refresh) is
 * fetched before (`Facts`) or requested after (`Effects`).
 */

export interface Facts {
  /** chats.get(chat_id) for a chat id the store has not seen (null when it 404s). */
  chat?: RemoteChat | null;
  /** I12: the device message is a copy of one of ours (getMessage returned 404). */
  deviceCopy?: boolean;
}

export interface Effects {
  refreshLines?: boolean;
  refreshAttention?: boolean;
  /** Outbound messages that reached `sent`: deferred device-copy checks can run. */
  becameSent: string[];
  typing?: { chatId: string; typing: boolean; handle: string | null };
}

export interface Reduced {
  changes: BusChange[];
  effects: Effects;
}

const LINE_DOT_EVENTS = new Set(['line.connected', 'line.disconnected', 'line.offline', 'line.degraded']);

export function reduce(store: Store, e: EventLike, facts: Facts = {}): Reduced {
  const out: Reduced = { changes: [], effects: { becameSent: [] } };
  const type = e.event_type;

  if (type.startsWith('message.')) reduceMessage(store, e, facts, out);
  else if (type.startsWith('reaction.')) reduceReaction(store, e, out);
  else if (type.startsWith('typing_indicator.')) reduceTyping(e, out);
  else if (type.startsWith('line.')) reduceLine(store, e, out);
  else if (type === 'binding.released') reduceBinding(store, e, out);
  else if (type === 'pre_order.fulfilled' || type === 'pool.member_added') out.effects.refreshLines = true;
  // webhook.test, call.* (O20, not built) and unknown types: nothing to apply.

  return out;
}

// ── message.* ───────────────────────────────────────────────────────────────

function reduceMessage(store: Store, e: EventLike, facts: Facts, out: Reduced): void {
  const data = messageData(e);
  if (!data) return;
  const type = e.event_type;
  const incoming = messageFromRemote(data.message, data.chat_id);
  const prev = store.storedMessage(incoming.id);

  if (data.chat_id && facts.chat) {
    store.upsertChat(facts.chat);
    out.changes.push({ kind: 'chat', id: facts.chat.id });
  }

  if (type === 'message.fallback_triggered') {
    // Records the service tried. Never sets the status on its own (C6): the
    // same report also produces message.sent or message.failed.
    const base: MessageView = prev ?? { ...incoming, status: incoming.status === 'scheduled' ? 'scheduled' : 'queued', sent_at: null, delivered_at: null, read_at: null };
    store.putMessage({ ...base, fallback: { service: data.fallback_service ?? 'SMS', at: data.triggered_at ?? e.created_at } });
    out.changes.push({ kind: 'message', id: incoming.id });
    return;
  }

  if (type === 'message.sent' && data.origin === 'device') {
    // I12: typed on the line's device. A copy of one of ours is dropped.
    if (facts.deviceCopy) return;
    incoming.origin = 'device';
  }
  if (type === 'message.held') incoming.held_at = data.held_at ?? e.created_at;

  const merged = mergeMessage(prev, incoming);
  merged.held_at = incoming.held_at ?? prev?.held_at ?? null; // later snapshots keep it
  store.putMessage(merged);
  out.changes.push({ kind: 'message', id: merged.id });
  if (incoming.reactions.length > 0) {
    // A snapshot that lists reactions replaces the stored ones. One without
    // any leaves them alone: reaction events keep them current.
    store.replaceReactions(merged.id, incoming.reactions);
    out.changes.push({ kind: 'reactions', id: merged.id });
  }

  const wasSent = prev ? ['sent', 'delivered', 'read'].includes(prev.status) : false;
  if (merged.direction === 'outbound' && !wasSent && ['sent', 'delivered', 'read'].includes(merged.status)) {
    out.effects.becameSent.push(merged.id);
  }

  const chatId = merged.chat_id ?? store.chatIdFor(merged.line_id, merged.direction === 'outbound' ? merged.to : merged.from);

  if (type === 'message.received') {
    placeReceived(store, merged, data.chat_id, facts.chat ?? null);
    if (data.contact_name) store.setContactName(merged.line_id, merged.from, data.contact_name);
    if (chatId) {
      store.bumpChat(chatId, data.received_at ?? merged.created_at, merged.service);
      if (!prev) store.incUnread(chatId);
      out.changes.push({ kind: 'chat', id: chatId });
    }
    return;
  }

  if (type === 'message.read' && merged.direction === 'inbound' && data.chat_id) {
    // Our own mark-read, from any client.
    store.clearUnread(data.chat_id, merged.read_at ?? e.created_at);
    out.changes.push({ kind: 'chat', id: data.chat_id });
    return;
  }

  if (chatId) {
    // Only a new message moves the chat; a status change keeps its place.
    store.bumpChat(chatId, prev ? '' : merged.created_at, merged.service);
    out.changes.push({ kind: 'chat', id: chatId });
  }
}

/**
 * chat_keys gets (line, from) → chat only for a chat known to be 1:1. In a
 * group, `from` is a member's handle: writing it would put that person's
 * later 1:1 messages in the group (§4.6.2).
 */
function placeReceived(store: Store, m: MessageView, chatId: string | null, fetched: RemoteChat | null): void {
  if (!chatId) return;
  const row = store.chatRow(chatId);
  const isGroup = fetched?.is_group ?? (row ? (row.is_group === null ? undefined : row.is_group === 1) : undefined);
  const contactHandle = fetched?.contact_handle ?? (row ? String(row.contact_handle) : null);
  const from = normalizeHandle(m.from);
  if (isGroup === false || (isGroup === undefined && contactHandle && normalizeHandle(contactHandle) === from)) {
    store.setChatKey(m.line_id, from, chatId);
  }
}

// ── reaction.* ──────────────────────────────────────────────────────────────

function reduceReaction(store: Store, e: EventLike, out: Reduced): void {
  const d = reactionData(e);
  if (!d) return;
  const view: ReactionView = {
    type: d.reaction_type as ReactionView['type'],
    emoji: d.reaction_emoji,
    direction: d.direction,
    handle: d.handle,
    at: d.at ?? e.created_at,
  };
  if (e.event_type === 'reaction.removed') {
    store.removeReaction(d.parent_message_id, d.direction, d.handle);
  } else {
    // reaction.added: a later one with the same reaction_id replaces the type.
    store.upsertReaction(d.parent_message_id, view, d.reaction_id);
  }
  out.changes.push({ kind: 'reactions', id: d.parent_message_id });
}

// ── typing_indicator.* ──────────────────────────────────────────────────────

function reduceTyping(e: EventLike, out: Reduced): void {
  const d = typingData(e);
  if (!d) return;
  out.effects.typing = { chatId: d.chat_id, typing: e.event_type === 'typing_indicator.started', handle: d.from_handle };
}

// ── line.* ──────────────────────────────────────────────────────────────────

function reduceLine(store: Store, e: EventLike, out: Reduced): void {
  const lineId = lineIdOf(e);
  if (!lineId) return;
  const d = e.data;
  const type = e.event_type;
  out.changes.push({ kind: 'line', id: lineId });

  if (LINE_DOT_EVENTS.has(type)) {
    store.setLineEvent(lineId, type, e.created_at);
    out.effects.refreshAttention = true;
  }
  switch (type) {
    case 'line.connected':
      out.effects.refreshLines = true; // a hand-over can add a line
      break;
    case 'line.quota_warning':
    case 'line.quota_exceeded':
      out.changes.push({ kind: 'quota', id: lineId });
      break;
    case 'line.capability_changed': {
      const caps = obj(d, 'runtime_capabilities') ?? obj(d, 'capabilities');
      if (caps) store.setLineCapabilities(lineId, caps as Record<string, CapabilityState>);
      break;
    }
    case 'line.terminated':
      store.setLineEnded(lineId, e.created_at);
      out.effects.refreshLines = true;
      break;
    case 'line.apple_id_flagged':
      store.setAppleIdFlagged(lineId, true);
      store.setLineEvent(lineId, type, e.created_at);
      out.effects.refreshAttention = true;
      break;
    case 'line.variant_changed':
    case 'line.variant_scheduled':
    case 'line.variant_unscheduled': {
      const line = obj(d, 'line');
      const patch: Record<string, unknown> = {};
      if (line && typeof line.inbound_only === 'boolean') patch.inbound_only = line.inbound_only;
      if (type === 'line.variant_unscheduled' || type === 'line.variant_changed') patch.pending_variant = null;
      const pending = obj(d, 'pending_variant');
      if (type === 'line.variant_scheduled' && pending) patch.pending_variant = pending;
      else if (type === 'line.variant_scheduled' && typeof d.inbound_only === 'boolean' && str(d, 'effective_at')) {
        patch.pending_variant = { inbound_only: d.inbound_only, effective_at: str(d, 'effective_at') };
      }
      store.updateLineData(lineId, patch);
      out.effects.refreshLines = true;
      break;
    }
    case 'line.phone_number_changed': {
      // The public docs do not give this event's data: the number is read from
      // its own key, or from the `line` object that other line events carry.
      const line = obj(d, 'line');
      const phone = str(d, 'phone_number') ?? str(d, 'new_phone_number') ?? (line && str(line, 'phone_number'));
      if (phone) store.setLinePhone(lineId, phone, isoMs(str(d, 'changed_at')) ?? e.created_at);
      break;
    }
    case 'line.protection_changed': {
      // [M] carries only data.line; applied when changed_at is later.
      const line = obj(d, 'line');
      const protection = (line && isObj(line.protection) ? line.protection : null) ?? obj(d, 'protection');
      if (protection) store.setLineProtection(lineId, protection, isoMs(str(d, 'changed_at') ?? str(protection, 'changed_at')) ?? e.created_at);
      break;
    }
    default:
      break;
  }
}

// ── binding.released ────────────────────────────────────────────────────────

function reduceBinding(store: Store, e: EventLike, out: Reduced): void {
  const lineId = str(e.data, 'line_id');
  const handle = str(e.data, 'contact_handle');
  if (!lineId || !handle) return;
  // Any reason, known or not, is a release (I11).
  const chatId = store.setBindingReleased(lineId, handle, stamp(str(e.data, 'released_at')) ?? e.created_at);
  if (chatId) out.changes.push({ kind: 'chat', id: chatId });
}

// ── messages read from the API (reconcile, history pages) ───────────────────

/**
 * Merges a message read from the API (not from an event) into the store.
 * `countUnread`: a new inbound message found during gap catch-up counts as
 * unread; history pages and the first sync never do.
 */
export function applyRemoteMessage(
  store: Store,
  remote: import('@/lib/backend/types').RemoteMessage,
  opts: { countUnread?: boolean } = {},
): BusChange[] {
  const changes: BusChange[] = [];
  const incoming = messageFromRemote(remote);
  const prev = store.storedMessage(incoming.id);
  const merged = mergeMessage(prev, incoming);
  store.putMessage(merged);
  changes.push({ kind: 'message', id: merged.id });
  if (incoming.reactions.length > 0 || (prev && prev.reactions.length === 0)) {
    store.replaceReactions(merged.id, incoming.reactions);
  }
  const chatId = merged.chat_id ?? store.chatIdFor(merged.line_id, merged.direction === 'outbound' ? merged.to : merged.from);
  if (chatId && !prev) {
    store.bumpChat(chatId, merged.created_at, merged.service);
    if (opts.countUnread && merged.direction === 'inbound') store.incUnread(chatId);
    changes.push({ kind: 'chat', id: chatId });
  }
  return changes;
}
