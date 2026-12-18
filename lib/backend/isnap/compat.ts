import 'server-only';
import type { Chat, Line, LineHealth, Message, QueueResponseData, WebhookDelivery, Webhook } from '@isnap/sdk';

/**
 * Version compatibility. The code is written against the published
 * @isnap/sdk 2.4.0 types. Fields that are only in newer OpenAPI types, or
 * whose availability is not confirmed, are declared here as optional, read
 * defensively, and never crash when absent. Unknown fields, enum values and
 * event types are ignored.
 *
 * Confirmed by the 2.4.0 `.d.ts`: MessageV1.system, Line.cancel_at,
 * Line.pending_variant, LineHealth.warnings, Chat.is_group, Chat.health.
 */

/** Fields on a message newer than SDK 2.4.0. */
export type MessageX = Message & {
  reason_detail?: Record<string, unknown> | null;
  content_retained?: boolean;
  engagement?: unknown;
  sender_in_contacts?: boolean | null;
};

/** Line protection, newer than SDK 2.4.0. */
export interface LineProtection {
  state?: string; // normal | slowed | paused | protect | down; unknown values are holds
  reason?: string | null;
  still_sending?: string | null;
  changed_at?: string | null;
}

export type LineX = Line & { protection?: LineProtection | null };

/** Newest types give non-BYOD lines `{ line_id, byod: false, state }`; 2.4.0 says 403. */
export type LineHealthX = LineHealth | { line_id: string; byod: false; state?: string | null };

export type ChatX = Chat;

/** GET /v1/attention: no SDK method, and the generated types are not exported. */
export interface AttentionEntry {
  line_id: string;
  phone_number: string | null;
  ownership: string;
  since: string | null;
  reasons: string[];
  detail_withheld: boolean;
}

/** GET /v1/chats/{chat_id}/participants: no SDK method. */
export interface Participant {
  handle: string;
  joined_at: string;
}

/** Manual paging: `CursorPage` is not exported by the SDK. */
export interface CursorPage<T> {
  items: T[];
  has_more: boolean;
  next_cursor: string | null;
}

/** message.held and message.released data, newer than SDK 2.4.0. */
export interface HeldEventData {
  held_at?: string;
  reason_detail?: Record<string, unknown> | null;
  outcome?: 'sent_to_device' | 'cancelled' | 'failed' | string;
}

/** call.missed and call.answered data, newer than SDK 2.4.0 (calls are not built). */
export interface CallEventData {
  call_id?: string;
  caller?: string;
  occurred_at?: string;
  duration_s?: number | null;
  service?: string;
  line_id?: string;
}

/** Queue summary fields newer than 2.4.0. */
export type QueueSummaryX = QueueResponseData['summary'] & {
  last_scheduled_at?: string | null;
  waiting_by_reason?: unknown;
};

/**
 * `summary.waiting_by_reason`, newer than SDK 2.4.0. iSnap sends a list of
 * `{reason, count, next_at}`; the view (QueueSummaryView) is an object
 * `{reason: count}`. An object is kept as it is, entries that are not a
 * reason and a count are skipped, and anything else is null.
 */
export function waitingByReason(raw: unknown): Record<string, number> | null {
  const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  if (Array.isArray(raw)) {
    const out: Record<string, number> = {};
    for (const e of raw as { reason?: unknown; count?: unknown }[]) {
      if (e && typeof e.reason === 'string' && isCount(e.count)) out[e.reason] = (out[e.reason] ?? 0) + e.count;
    }
    return out;
  }
  if (raw && typeof raw === 'object') return Object.fromEntries(Object.entries(raw).filter((kv): kv is [string, number] => isCount(kv[1])));
  return null;
}

/** Delivery-health fields of a subscription, not in the 2.4.0 WebhookV1 type. */
export type WebhookX = Omit<Webhook, 'events'> & {
  events?: string[] | null;
  failure_count?: number;
  last_success_at?: string | null;
  last_failure_at?: string | null;
};

export type DeliveryX = WebhookDelivery;
