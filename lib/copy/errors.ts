import type { ApiErrorBody, QuotaView } from '@/lib/view';
import { clock } from './time';

/**
 * Refusal sentences for the composer and other actions (docs:
 * errors and rate limits "Error format"). Branch on `code` with the
 * operation; never show or branch on iSnap's `message`. For an unknown code,
 * decide by status: retry a 429 after Retry-After with the same key, retry
 * 500/503 at most twice, never retry another 4xx.
 */
export type ApiError = ApiErrorBody['error'];

export const NO_ANSWER = 'No answer from iSnap. It may have gone. Try again will not send it twice.';

const QUOTA_CODES: Record<string, { bucket: string; field: keyof Pick<QuotaView, 'messages' | 'new_contacts' | 'known_contacts'> }> = {
  total_message_quota_exceeded: { bucket: 'messages', field: 'messages' },
  new_contact_quota_exceeded: { bucket: 'new contacts', field: 'new_contacts' },
  known_contact_quota_exceeded: { bucket: 'known contacts', field: 'known_contacts' },
};

const SENTENCES: Record<string, string> = {
  validation_failed: 'Some details are not valid.',
  bad_request: 'iSnap can only send to a phone number.',
  line_not_active: 'This line is not active, so it cannot send.',
  line_suspended: 'This line is suspended. Contact iSnap support.',
  forbidden: 'Your API key cannot use this line.',
  outbound_first_forbidden: 'This line can only answer people who wrote to it first.',
  not_found: 'The line, file or quoted message no longer exists.',
  idempotency_conflict: 'This conflicts with an earlier send. Check the thread first.',
  reply_to_cross_line: 'You can only quote a message from this line.',
  queue_full: "The line's queue is full.",
  pool_exhausted: 'No line in this pool has room.',
  line_pool_exhausted: 'The shared line is busy. Try again shortly.',
  quota_state_unavailable: 'The shared line is busy. Try again shortly.',
  internal_error: 'iSnap had a problem. Try again.',
  trial_needs_inbound: 'Your phone must reply first.',
  trial_scope_violation: 'A trial can only text the paired phone.',
  trial_attachments_unsupported: 'A trial can only send text.',
  unauthorized: 'The API key was refused.',
  // Reactions, typing and read receipts
  sms_reactions_not_supported: 'Reactions work only on iMessage messages.',
  multi_attachment_reaction: 'You cannot react to a message with several files.',
  reaction_recipient_unsupported: 'This contact cannot receive reactions.',
  parent_not_yet_acked: 'Wait until it is sent.',
  sms_read_receipt_not_supported: 'Read receipts work only on iMessage.',
  unsupported_handle: 'This works only with a phone number.',
  too_late_to_cancel: 'It already left.',
  attachment_expired: 'File no longer available.',
  upload_failed: 'The file could not be uploaded.',
  file_too_large: 'This file is too large to send.',
  audio_too_large: 'This audio file is too large to send.',
  avatar_fetch_failed: 'The contact photo could not be fetched. Nothing was sent.',
};

/** The sentence for a refusal. Times are viewer local. */
export function refusalSentence(err: ApiError, opts: { quota?: QuotaView | null; now?: number } = {}): string {
  const now = opts.now ?? Date.now();
  const at = (seconds: number | null) => clock(new Date(now + (seconds ?? 60) * 1000));
  if (err.kind === 'connection') return NO_ANSWER;
  if (err.code === 'minute_limit_exceeded') return `The line reached its per-minute limit. Try again at ${at(err.retry_after)}.`;
  if (err.code === 'hourly_limit_exceeded') return `The line reached its hourly limit. Try again at ${at(err.retry_after)}.`;
  const quota = QUOTA_CODES[err.code];
  if (quota) {
    // The time comes from lines.quota *_frees_at, never from retryAfter (which runs to midnight UTC).
    const frees = opts.quota?.[quota.field].frees_at;
    return `The line reached its 24-hour limit (${quota.bucket}). ${frees ? `Room frees at ${clock(frees)}.` : 'Room frees as older messages age out.'}`;
  }
  if (err.code === 'rate_limit_exceeded') return `Too many requests. Try again at ${at(err.retry_after)}.`;
  if (err.code === 'lookup_rate_limit_exceeded') return `Lookup limit reached. Try again at ${at(err.retry_after)}.`;
  if (err.code === 'validation_failed' && err.issues.length > 0) {
    return `Some details are not valid: ${err.issues.map((i) => i.path || i.code).join(', ')}.`;
  }
  if (SENTENCES[err.code]) return SENTENCES[err.code]!;
  if (err.status === 429) return `Too many requests. Try again at ${at(err.retry_after)}.`;
  if (err.status >= 500) return 'iSnap had a problem. Try again.';
  return 'iSnap refused this.';
}

/**
 * What a failed send offers:
 * - 'retry_same_key': no answer, a timeout, a 5xx, or a 429. Try again re-posts the same key.
 * - 'edit_discard': any other 4xx. Edit puts the words back; no Try again.
 */
export function sendRecovery(err: ApiError): 'retry_same_key' | 'edit_discard' {
  if (err.kind === 'connection' || err.status === 0 || err.status >= 500 || err.status === 429) return 'retry_same_key';
  return 'edit_discard';
}

/** When a 429 may be retried: quota codes wait for `*_frees_at`, others for retryAfter. Auto-retry only when ≤ 60 s. */
export function retryAt(err: ApiError, quota?: QuotaView | null, now = Date.now()): { at: number; auto: boolean } | null {
  if (err.status !== 429) return null;
  const q = QUOTA_CODES[err.code];
  const frees = q ? quota?.[q.field].frees_at : null;
  const at = frees ? Date.parse(frees) : now + (err.retry_after ?? 60) * 1000;
  return { at, auto: !q && (err.retry_after ?? 61) <= 60 };
}

export function isQuotaCode(code: string): boolean {
  return code in QUOTA_CODES;
}

/** Permanent 422 codes disable a control; others do not. */
export const PERMANENT_422 = {
  reaction: ['sms_reactions_not_supported', 'multi_attachment_reaction', 'reaction_recipient_unsupported'],
  typing: ['sms_typing_not_supported', 'unsupported_handle'], // as in the SDK's chat-sdk adapter
  markRead: ['sms_read_receipt_not_supported', 'unsupported_handle'],
} as const;
