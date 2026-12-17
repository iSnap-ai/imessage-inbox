import type { MessageView, QueueInfo, Service } from '@/lib/view';
import { clock, when } from './time';

/**
 * Receipts, service notes and composer words (spec C5, C6, §5.0).
 * `sent` means handed to Apple (it can still fail). On iMessage, delivered
 * and read come from Apple; read only if the contact shares read receipts.
 * SMS and RCS have no delivered and no read.
 */
export function receiptText(m: MessageView): string | null {
  if (m.direction !== 'outbound') return null;
  const smsLike = m.service === 'SMS' || m.service === 'RCS';
  switch (m.status) {
    case 'read':
      return smsLike ? 'Sent' : m.read_at ? `Read ${clock(m.read_at)}` : 'Read';
    case 'delivered':
      return smsLike ? 'Sent' : 'Delivered';
    case 'sent':
      return 'Sent';
    default:
      return null;
  }
}

/**
 * `message.fallback_triggered` says the message went out, or was attempted,
 * over `fallback_service`. Never "fell back": the event also fires when the
 * device sent SMS directly. Nothing is said until sent or failed arrives.
 */
export function fallbackNote(m: MessageView): string | null {
  if (!m.fallback) return null;
  if (m.status === 'failed') return `Tried as ${m.fallback.service}`;
  if (m.status === 'sent' || m.status === 'delivered' || m.status === 'read') return `Went as ${m.fallback.service}`;
  return null;
}

/** Right after the 202: "Leaves now", or "#2 in line · next slot 3:12 PM". */
export function queueNote(q: QueueInfo | null): string | null {
  if (!q) return null;
  if (q.queue_position === 0) return 'Leaves now';
  return `#${q.queue_position} in line${q.next_slot_available_at ? ` · next slot ${when(q.next_slot_available_at)}` : ''}`;
}

/** The composer placeholder follows the chat's last known service. */
export function composerPlaceholder(service: Service): string {
  if (service === 'iMessage') return 'iMessage';
  if (service === 'SMS') return 'Text Message';
  if (service === 'RCS') return 'RCS Message';
  return 'Message';
}

export function serviceBadge(service: Service): string | null {
  return service;
}

export const SEND_WARNINGS = {
  accepted: 'Accepted is not sent: the line sends it when it can.',
  twice: 'A message can reach the recipient twice when an outcome report was lost.',
  realPerson: 'Every send reaches a real person.',
};
