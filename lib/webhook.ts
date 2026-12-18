import 'server-only';
import { verifyWebhook } from '@/lib/backend/isnap/events';
import type { Store } from '@/lib/store/queries';
import { log } from '@/lib/log';

/**
 * The iSnap webhook receiver (P-53, P-54; docs: webhooks overview and
 * delivery). The signature is its only authentication.
 *
 * 1. Verify the raw body (never a re-serialized one) with verifyWebhook,
 *    against every secret in ISNAP_WEBHOOK_SECRET, newest first (rotation).
 *    The default tolerance of 300 s applies.
 * 2. A bad signature gets 400 with an empty body. Never 410: it turns the
 *    subscription off.
 * 3. Store the body in inbox_events (a duplicate event_id is ignored), then
 *    answer 204 with an empty body: iSnap keeps the first 1,024 characters of
 *    the response, readable by any key on the account. Answer within 10 s.
 * 4. Process after the response. A start-up job drains anything left.
 * 5. webhook.test probes and unknown types get 204 too.
 * The X-iSnap-* headers are not relied on: `isnap listen` does not send them.
 */
export function receiveWebhook(
  raw: string,
  headers: Headers,
  secrets: readonly string[],
  store: Store,
  now?: () => number,
): { status: 204 | 400; process: boolean; eventId: string | null } {
  if (secrets.length === 0) return { status: 400, process: false, eventId: null };
  let eventId: string;
  let eventType: string;
  try {
    const event = verifyWebhook(raw, headers, secrets, now ? { now } : undefined);
    eventId = event.event_id;
    eventType = event.event_type;
  } catch {
    log.warn('webhook refused', { code: 'invalid_signature' });
    return { status: 400, process: false, eventId: null };
  }
  if (eventType === 'webhook.test') return { status: 204, process: false, eventId };
  store.putInboxEvent(eventId, raw);
  return { status: 204, process: true, eventId };
}
