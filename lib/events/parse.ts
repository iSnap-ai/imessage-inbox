import type { RemoteMessage } from '@/lib/backend/types';

/**
 * Hand-written run-time guards for the event fields the reducer reads
 * (§4.6.1 step 1). The SDK types only `message.*` and `reaction.*` data, and
 * types `MessageEvent.data` as `{ message }` only, so `chat_id`,
 * `contact_name`, `received_at` and `origin` are read here and checked.
 * A guard returns null when a field the reducer needs is missing.
 */

export interface EventLike {
  event_id: string;
  event_type: string;
  created_at: string;
  data: Record<string, unknown>;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const s = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/**
 * A timestamp as it is stored and served: UTC with milliseconds (P-62). iSnap
 * says ISO 8601 in UTC and no more for some fields, so any precision or offset
 * is read. Null for text that is not a date.
 */
export function isoMs(v: string | null): string | null {
  const at = v === null ? NaN : Date.parse(v);
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

/**
 * The line an event belongs to: `data.line_id`, `data.message.line_id`, or
 * `data.line.id` (line.connected, .disconnected, .terminated, .variant_changed
 * and the [M] .protection_changed carry a `line` object instead).
 */
export function lineIdOf(e: EventLike): string | null {
  const d = e.data;
  if (s(d.line_id)) return d.line_id as string;
  if (isObj(d.message) && s(d.message.line_id)) return d.message.line_id as string;
  if (isObj(d.line) && s(d.line.id)) return d.line.id as string;
  return null;
}

export interface MessageEventData {
  message: RemoteMessage;
  chat_id: string | null;
  contact_name: string | null;
  received_at: string | null;
  origin: 'api' | 'device' | null;
  fallback_service: string | null;
  triggered_at: string | null;
  held_at: string | null; // [M] message.held
}

export function messageData(e: EventLike): MessageEventData | null {
  const d = e.data;
  const m = d.message;
  if (!isObj(m)) return null;
  if (!s(m.id) || !s(m.line_id) || !s(m.status) || !s(m.created_at)) return null;
  if (m.direction !== 'inbound' && m.direction !== 'outbound') return null;
  const message: RemoteMessage = {
    ...(m as unknown as RemoteMessage),
    to: typeof m.to === 'string' ? m.to : '',
    from: typeof m.from === 'string' ? m.from : '',
    body: typeof m.body === 'string' ? m.body : null,
    attachments: Array.isArray(m.attachments) ? (m.attachments as RemoteMessage['attachments']) : [],
    reactions: Array.isArray(m.reactions) ? (m.reactions as RemoteMessage['reactions']) : [],
    metadata: isObj(m.metadata) ? m.metadata : isObj(d.metadata) ? d.metadata : null,
    // The message's own value, null included. data.schedule_reason stands in
    // for a missing key only, and never on message.released, where it names
    // the hold the message has left.
    schedule_reason: m.schedule_reason !== undefined || e.event_type === 'message.released' ? s(m.schedule_reason) : s(d.schedule_reason),
    scheduled_for: s(m.scheduled_for) ?? s(d.scheduled_for),
  };
  const origin = d.origin === 'device' ? 'device' : d.origin === 'api' ? 'api' : null;
  return {
    message,
    chat_id: s(d.chat_id),
    contact_name: s(d.contact_name),
    received_at: s(d.received_at),
    origin,
    fallback_service: s(d.fallback_service),
    triggered_at: s(d.triggered_at),
    held_at: s(d.held_at),
  };
}

export interface ReactionEventData {
  parent_message_id: string;
  reaction_id: string | null;
  reaction_type: string;
  reaction_emoji: string | null;
  line_id: string;
  direction: 'inbound' | 'outbound';
  handle: string | null; // from_handle (inbound) or actor_handle (outbound)
  at: string | null;
}

export function reactionData(e: EventLike): ReactionEventData | null {
  const d = e.data;
  if (!s(d.parent_message_id) || !s(d.line_id)) return null;
  const direction = d.direction === 'outbound' ? 'outbound' : d.direction === 'inbound' ? 'inbound' : null;
  if (!direction) return null;
  return {
    parent_message_id: d.parent_message_id as string,
    reaction_id: s(d.reaction_id),
    reaction_type: s(d.reaction_type) ?? 'custom',
    reaction_emoji: s(d.reaction_emoji),
    line_id: d.line_id as string,
    direction,
    // Narrow on direction: from_handle exists only inbound, actor_handle only outbound.
    handle: direction === 'inbound' ? s(d.from_handle) : s(d.actor_handle),
    at: s(d.received_at) ?? s(d.added_at) ?? s(d.removed_at),
  };
}

export interface TypingEventData {
  chat_id: string;
  line_id: string;
  from_handle: string | null;
  at: string;
}

export function typingData(e: EventLike): TypingEventData | null {
  const d = e.data;
  if (!s(d.chat_id) || !s(d.line_id)) return null;
  return {
    chat_id: d.chat_id as string,
    line_id: d.line_id as string,
    from_handle: s(d.from_handle),
    at: s(d.started_at) ?? s(d.stopped_at) ?? e.created_at,
  };
}

export function str(d: Obj, key: string): string | null {
  return s(d[key]);
}

export function obj(d: Obj, key: string): Obj | null {
  return isObj(d[key]) ? (d[key] as Obj) : null;
}

export { isObj };
