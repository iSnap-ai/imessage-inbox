import type { MessageStatus, MessageView } from '@/lib/view';

/**
 * Status merge (spec §4.6.3; docs: sending-messages "Building the status from
 * events", concepts "Message statuses"). Events arrive late, twice and out of
 * order; this function makes the order irrelevant:
 *
 * 1. `cancelled` is final.
 * 2. A set `failed_at` means failed, even if a later snapshot says `sent`.
 * 3. Otherwise keep the furthest of sent < delivered < read. Copy every
 *    timestamp that is set and never clear one (`read` can come with
 *    `delivered_at` null; `delivered` can arrive before `sent`).
 * 4. Before `sent`, a message moves between `scheduled` and `queued` both
 *    ways: apply the latest snapshot.
 * 6. Inbound messages stay `delivered`; `read` exists only for outbound.
 * 7. `queue_info` is filled only in the 202 of a new send: keep the stored copy.
 * 8. `message.fallback_triggered` never moves the status (handled by the reducer).
 * 9. A held message that enters the reply lane gains `reply_lane` and loses
 *    `priority`, once and never back: one stays true, the other stays false.
 */

const TIMESTAMPS = ['queued_at', 'sent_at', 'delivered_at', 'read_at', 'failed_at', 'cancelled_at'] as const;
const PROGRESS: Record<string, number> = { sent: 1, delivered: 2, read: 3 };

export function isFinal(status: MessageStatus): boolean {
  return status === 'cancelled' || status === 'failed' || status === 'read';
}

/** True while iSnap can still change the status of an outbound message. */
export function isOpen(status: MessageStatus): boolean {
  return status === 'queued' || status === 'scheduled' || status === 'sent' || status === 'delivered';
}

export function mergeMessage(prev: MessageView | null, next: MessageView): MessageView {
  if (!prev) return { ...next, status: decideStatus(null, next, next) };

  const merged: MessageView = {
    ...prev,
    // Content and routing: the latest snapshot, keeping what it leaves out.
    body: next.body ?? prev.body,
    kind: next.kind,
    service: next.service ?? prev.service,
    effect: next.effect ?? prev.effect,
    reply_to_message_id: next.reply_to_message_id ?? prev.reply_to_message_id,
    attachments: next.attachments.length > 0 ? next.attachments : prev.attachments,
    scheduled_for: next.scheduled_for,
    schedule_reason: next.schedule_reason,
    reply_lane: next.reply_lane || prev.reply_lane,
    priority: next.priority && prev.priority,
    error_code: next.error_code ?? prev.error_code,
    error_message: next.error_message ?? prev.error_message,
    system: next.system || prev.system,
    content_retained: next.content_retained ?? prev.content_retained,
    // The numbers belong to the hold they came with: another reason drops them.
    reason_detail: next.reason_detail ?? (next.schedule_reason && next.schedule_reason === prev.schedule_reason ? prev.reason_detail : null),
    sender_in_contacts: next.sender_in_contacts ?? prev.sender_in_contacts,
    chat_id: next.chat_id ?? prev.chat_id,
    inbox_send_id: prev.inbox_send_id ?? next.inbox_send_id,
    queue_info: prev.queue_info ?? next.queue_info,
    origin: prev.origin ?? next.origin,
  };
  for (const key of TIMESTAMPS) merged[key] = next[key] ?? prev[key];
  merged.status = decideStatus(prev, next, merged);
  return merged;
}

function decideStatus(prev: MessageView | null, next: MessageView, merged: MessageView): MessageStatus {
  if (merged.direction === 'inbound') return 'delivered';
  if (prev?.status === 'cancelled' || next.status === 'cancelled' || merged.cancelled_at) return 'cancelled';
  if (merged.failed_at || prev?.status === 'failed' || next.status === 'failed') return 'failed';

  const fromStamps = merged.read_at ? 3 : merged.delivered_at ? 2 : merged.sent_at ? 1 : 0;
  const rank = Math.max(PROGRESS[prev?.status ?? ''] ?? 0, PROGRESS[next.status] ?? 0, fromStamps);
  if (rank === 3) return 'read';
  if (rank === 2) return 'delivered';
  if (rank === 1) return 'sent';

  // Before sent: the latest snapshot decides between scheduled and queued.
  return next.status === 'scheduled' ? 'scheduled' : 'queued';
}
