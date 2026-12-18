/**
 * kit/vectors/status-merge.json: how message snapshots (iSnap messages from
 * events or the API, in arrival order) merge into the stored message view
 * (lib/events/map.ts, then lib/events/status.ts).
 */
import type { RemoteMessage } from '@/lib/backend/types';
import { messageFromRemote } from '@/lib/events/map';
import { mergeMessage } from '@/lib/events/status';
import type { MessageView } from '@/lib/view';

export interface MergeCase {
  name: string;
  /** Applied in order, each over `base`. */
  snapshots: Partial<RemoteMessage>[];
  merged: MessageView;
}

export const BASE: RemoteMessage = {
  id: 'msg_KitMerge00000000000000001',
  line_id: 'line_KitMerge0000000000000001',
  direction: 'outbound',
  kind: 'message',
  to: '+12025550110',
  from: '+12025550100',
  body: 'Hello',
  service: null,
  status: 'queued',
  reply_to_message_id: null,
  metadata: { inbox_send_id: 'kit-key-0001' },
  attachments: [],
  reactions: [],
  scheduled_for: null,
  schedule_reason: null,
  created_at: '2026-12-01T10:00:00.000Z',
  queued_at: '2026-12-01T10:00:00.000Z',
  sent_at: null,
  delivered_at: null,
  read_at: null,
  failed_at: null,
  cancelled_at: null,
  error_code: null,
  error_message: null,
};

export function runMerge(snapshots: Partial<RemoteMessage>[]): MessageView {
  let merged: MessageView | null = null;
  for (const s of snapshots) merged = mergeMessage(merged, messageFromRemote({ ...BASE, ...s } as RemoteMessage));
  return merged!;
}

const t = (s: number) => `2026-12-01T10:00:${String(s).padStart(2, '0')}.000Z`;

export function statusVectors() {
  const cases: { name: string; snapshots: Partial<RemoteMessage>[] }[] = [
    { name: 'queued, sent, delivered, read in order', snapshots: [{}, { status: 'sent', sent_at: t(1), service: 'iMessage' }, { status: 'delivered', delivered_at: t(2) }, { status: 'read', read_at: t(3) }] },
    { name: 'delivered before sent keeps delivered and both times', snapshots: [{}, { status: 'delivered', delivered_at: t(2), service: 'iMessage' }, { status: 'sent', sent_at: t(1) }] },
    { name: 'read with delivered_at null', snapshots: [{}, { status: 'read', read_at: t(3), delivered_at: null }] },
    { name: 'a late sent after read stays read', snapshots: [{}, { status: 'read', read_at: t(3) }, { status: 'sent', sent_at: t(1) }] },
    { name: 'failed stays failed after a late sent', snapshots: [{}, { status: 'failed', failed_at: t(2), error_code: 'no_terminal_ack', error_message: 'The device never reported an outcome.' }, { status: 'sent', sent_at: t(1) }] },
    { name: 'a set failed_at means failed even when the snapshot says sent', snapshots: [{}, { status: 'sent', sent_at: t(1), failed_at: t(2) }] },
    { name: 'failed with no error code', snapshots: [{}, { status: 'failed', failed_at: t(2) }] },
    { name: 'cancelled is final', snapshots: [{ status: 'scheduled', scheduled_for: t(30), schedule_reason: 'quiet_hours' }, { status: 'cancelled', cancelled_at: t(1) }, { status: 'queued' }, { status: 'sent', sent_at: t(2) }] },
    { name: 'scheduled to queued and back before sent', snapshots: [{}, { status: 'scheduled', scheduled_for: t(40), schedule_reason: 'quiet_hours' }, { status: 'queued', scheduled_for: null, schedule_reason: null }, { status: 'scheduled', scheduled_for: t(50), schedule_reason: 'daily_limit' }] },
    { name: 'a timestamp is never cleared', snapshots: [{}, { status: 'sent', sent_at: t(1) }, { status: 'sent', sent_at: null }] },
    { name: 'an unknown status counts as queued', snapshots: [{ status: 'held_for_review' }] },
    { name: 'inbound messages stay delivered; read_at is kept', snapshots: [{ direction: 'inbound', status: 'delivered', delivered_at: t(0), to: '+12025550100', from: '+12025550110', metadata: null }, { direction: 'inbound', status: 'read', read_at: t(4), to: '+12025550100', from: '+12025550110', metadata: null }] },
    { name: 'the first queue_info is kept: events carry none', snapshots: [{ queue_info: { queue_position: 2, is_new_contact: true, messages_ahead_in_queue: 1, daily_replies_used: 0 } }, { status: 'sent', sent_at: t(1), queue_info: null }] },
    { name: 'queue_info keeps only known fields, and drops a value of the wrong type', snapshots: [{ queue_info: { queue_position: 0, is_new_contact: false, reply_lane: true, daily_slot_of: 'new_contacts', target_activity_hour: '9', extra_field: 1 } }] },
    { name: 'queue_info without queue_position is null', snapshots: [{ queue_info: { is_new_contact: true } }] },
    { name: 'the body, service, effect and files of a later snapshot win; missing ones are kept', snapshots: [{ body: 'First', service: 'iMessage', effect: { type: 'bubble', name: 'slam' }, attachments: [{ id: 'att_KitMerge00000000000000001', content_type: 'image/png', filename: 'a.png', size_bytes: 10, duration_ms: null }] }, { body: null, service: null, effect: null, attachments: [] }] },
    { name: 'an unknown effect is dropped', snapshots: [{ effect: { type: 'confetti_cannon', name: 'boom' } }] },
    { name: 'reason_detail keeps known keys and is dropped when the hold ends', snapshots: [{ status: 'scheduled', schedule_reason: 'daily_limit', reason_detail: { used: 50, limit: 50, resets_at: t(59), next_at: null, unknown_key: 'x' } }, { status: 'scheduled', schedule_reason: 'daily_limit', reason_detail: null }, { status: 'sent', sent_at: t(1), schedule_reason: null, reason_detail: null }] },
    { name: 'reason_detail is dropped when the hold takes another reason, even if the new one has no numbers', snapshots: [{ status: 'scheduled', scheduled_for: t(59), schedule_reason: 'unengaged_budget', reason_detail: { used: 20, limit: 20, resets_at: t(59) } }, { status: 'scheduled', scheduled_for: null, schedule_reason: 'line_protect', reason_detail: null }] },
    { name: 'reason_detail with no known key is null', snapshots: [{ status: 'scheduled', schedule_reason: 'other', reason_detail: { something: 1 } }] },
    { name: 'the first inbox_send_id is kept', snapshots: [{}, { metadata: { inbox_send_id: 'kit-key-0002' } }, { metadata: null }] },
    { name: 'system, reply_lane and content_retained', snapshots: [{ system: true, reply_lane: true, content_retained: false }, { system: false, reply_lane: false }] },
    { name: 'priority ends when a held message enters the reply lane; an older snapshot that arrives late does not bring it back', snapshots: [{ priority: true }, { status: 'scheduled', schedule_reason: 'quiet_hours', priority: true }, { priority: false, reply_lane: true }, { status: 'scheduled', schedule_reason: 'quiet_hours', priority: true, reply_lane: false }] },
    { name: 'an unknown service and kind are read as null and message', snapshots: [{ service: 'Carrier Pigeon', kind: 'sticker' as RemoteMessage['kind'] }] },
  ];
  return {
    note:
      'Each case applies snapshots in order. A snapshot is an iSnap message: the fields of base, replaced by the ones the snapshot gives. Map each snapshot to the message view, merge it over the result so far (the first one over nothing), and compare with merged. The local fields (chat_id, origin, fallback, held_at, sender_name) start empty here: the reducer sets them (see ingest.json).',
    base: BASE,
    cases: cases.map((c): MergeCase => ({ ...c, merged: runMerge(c.snapshots) })),
  };
}
