import type { RemoteLine, RemoteMessage } from '@/lib/backend/types';
import type { AttachmentRef, AttentionEntry, Effect, LineView, MessageStatus, MessageView, QueueInfo, ReactionView, ReasonDetail, Service } from '@/lib/view';
import { stamp } from '@/lib/timestamps';

/** Maps an iSnap MessageV1 (from the API or an event) to the view shape. Local fields start empty. */
export function messageFromRemote(m: RemoteMessage, chatId: string | null = null): MessageView {
  const metadata = m.metadata ?? null;
  const sendId = metadata && typeof metadata.inbox_send_id === 'string' ? metadata.inbox_send_id : null;
  return {
    id: m.id,
    line_id: m.line_id,
    chat_id: chatId,
    direction: m.direction === 'inbound' ? 'inbound' : 'outbound',
    kind: m.kind === 'voice' || m.kind === 'reaction' ? m.kind : 'message',
    from: m.from,
    to: m.to,
    body: m.body ?? null,
    status: toStatus(m.status),
    service: toService(m.service),
    effect: toEffect(m.effect),
    reply_to_message_id: m.reply_to_message_id ?? null,
    use_typing_indicator: Boolean(m.use_typing_indicator),
    system: Boolean(m.system),
    attachments: (m.attachments ?? []).map(toAttachment),
    reactions: reactionsFromRemote(m),
    scheduled_for: stamp(m.scheduled_for),
    schedule_reason: m.schedule_reason ?? null,
    reply_lane: Boolean(m.reply_lane),
    priority: Boolean(m.priority),
    cancel_on_reply: Boolean(m.cancel_on_reply),
    ignore_quiet_hours: Boolean(m.ignore_quiet_hours),
    created_at: stamp(m.created_at),
    queued_at: stamp(m.queued_at),
    sent_at: stamp(m.sent_at),
    delivered_at: stamp(m.delivered_at),
    read_at: stamp(m.read_at),
    failed_at: stamp(m.failed_at),
    cancelled_at: stamp(m.cancelled_at),
    error_code: m.error_code ?? null,
    error_message: m.error_message ?? null,
    content_retained: typeof m.content_retained === 'boolean' ? m.content_retained : null,
    reason_detail: toReasonDetail(m.reason_detail),
    sender_in_contacts: typeof m.sender_in_contacts === 'boolean' ? m.sender_in_contacts : null,
    inbox_send_id: sendId,
    queue_info: toQueueInfo(m.queue_info),
    origin: null,
    fallback: null,
    held_at: null,
    sender_name: null,
  };
}

/**
 * The view's AttentionEntry out of an entry, as iSnap sends it or as a row
 * holds it. iSnap can add fields to any object; a view never passes one on
 * (kit/PORTING.md P-6).
 */
export const attentionEntry = (e: AttentionEntry): AttentionEntry => ({
  line_id: e.line_id,
  phone_number: e.phone_number,
  ownership: e.ownership,
  since: stamp(e.since),
  reasons: e.reasons,
  detail_withheld: e.detail_withheld,
});

/** A line's pending_variant, from iSnap or from a row, with the fields of the view (P-6). */
export const pendingVariant = (v: RemoteLine['pending_variant']): LineView['pending_variant'] => (v ? { inbound_only: v.inbound_only, effective_at: stamp(v.effective_at) } : null);

export function reactionsFromRemote(m: RemoteMessage): ReactionView[] {
  return (m.reactions ?? []).map((r) => ({
    type: r.reaction_type as ReactionView['type'],
    emoji: r.reaction_emoji ?? null,
    direction: r.direction === 'outbound' ? 'outbound' : 'inbound',
    handle: r.from_handle ?? null,
    at: stamp(r.created_at),
  }));
}

const STATUSES: MessageStatus[] = ['queued', 'scheduled', 'sent', 'delivered', 'read', 'failed', 'cancelled'];

function toStatus(s: string): MessageStatus {
  return (STATUSES as string[]).includes(s) ? (s as MessageStatus) : 'queued';
}

function toService(s: string | null | undefined): Service {
  return s === 'iMessage' || s === 'SMS' || s === 'RCS' ? s : null;
}

function toEffect(e: unknown): Effect | null {
  if (!e || typeof e !== 'object') return null;
  const { type, name } = e as { type?: unknown; name?: unknown };
  if ((type === 'bubble' || type === 'screen') && typeof name === 'string') return { type, name } as Effect;
  return null;
}

function toAttachment(a: RemoteMessage['attachments'][number]): AttachmentRef {
  return {
    id: a.id,
    content_type: a.content_type,
    filename: a.filename,
    size_bytes: a.size_bytes,
    duration_ms: a.duration_ms ?? null,
    expires_at: typeof a.expires_at === 'string' ? stamp(a.expires_at) : null,
  };
}

function toQueueInfo(q: unknown): QueueInfo | null {
  if (!q || typeof q !== 'object') return null;
  const v = q as Record<string, unknown>;
  if (typeof v.queue_position !== 'number') return null;
  return {
    queue_position: v.queue_position,
    is_new_contact: Boolean(v.is_new_contact),
    messages_ahead_in_queue: typeof v.messages_ahead_in_queue === 'number' ? v.messages_ahead_in_queue : undefined,
    daily_slot_of: typeof v.daily_slot_of === 'string' ? v.daily_slot_of : undefined,
    target_activity_hour: typeof v.target_activity_hour === 'number' ? v.target_activity_hour : undefined,
    next_slot_available_at: typeof v.next_slot_available_at === 'string' ? stamp(v.next_slot_available_at) : undefined,
    reply_lane: typeof v.reply_lane === 'boolean' ? v.reply_lane : undefined,
    daily_replies_used: typeof v.daily_replies_used === 'number' ? v.daily_replies_used : undefined,
    daily_reply_limit: typeof v.daily_reply_limit === 'number' ? v.daily_reply_limit : undefined,
  };
}

/** [M] `reason_detail`: unknown keys are ignored. */
function toReasonDetail(d: unknown): ReasonDetail | null {
  if (!d || typeof d !== 'object') return null;
  const v = d as Record<string, unknown>;
  const out: ReasonDetail = {};
  for (const key of ['used', 'limit', 'replied', 'of', 'recipients'] as const) {
    if (typeof v[key] === 'number') out[key] = v[key] as number;
  }
  for (const key of ['resets_at', 'next_at', 'spread_until'] as const) {
    if (typeof v[key] === 'string' || v[key] === null) out[key] = stamp(v[key] as string | null);
  }
  return Object.keys(out).length > 0 ? out : null;
}
