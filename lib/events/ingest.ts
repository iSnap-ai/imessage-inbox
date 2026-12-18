import 'server-only';
import type { Store } from '@/lib/store/queries';
import type { RemoteChat, RemoteMessage } from '@/lib/backend/types';
import { errCode } from '@/lib/backend/errors';
import {
  isBindingEvent,
  isLineEvent,
  isMessageEvent,
  isPoolEvent,
  isPreOrderEvent,
  isReactionEvent,
  isTypingIndicatorEvent,
  parseWebhookEvent,
  type WebhookEventBase,
} from '@/lib/backend/isnap/events';
import { log } from '@/lib/log';
import { stamp } from '@/lib/timestamps';
import type { Bus, BusChange } from './bus';
import { lineIdOf, messageData, reactionData, type EventLike, type MessageEventData } from './parse';
import { reduce, type Facts } from './reducer';

/**
 * ingest(event) (spec §4.6.1). Every event source calls it: the iSnap event
 * stream, the webhook receiver, the events feed, and the demo simulator.
 *
 * 1. Parse with the SDK's parseWebhookEvent (or take verifyWebhook's output).
 * 2. Skip families the inbox does not use, storing none of their data.
 * 3. Scope filter: drop events for lines outside the known-line set, after one
 *    debounced listMine() refresh.
 * 4. I13: drop a previous owner's events when the line has `owned_since`.
 * 5. Fetch what the reducer needs from the network (a new chat, the I12 check).
 * 6. In ONE transaction: insert event_id into events_seen (a conflict means a
 *    duplicate: stop), reduce, append to change_log.
 * 7. Publish to the bus. Log only the type and ids.
 *
 * `deferred`: the event is kept in inbox_events (I12) and runs again later.
 * Whoever runs a stored body deletes its row afterwards: see processStored.
 */

export interface IngestDeps {
  store: Store;
  bus: Bus;
  getChat(id: string): Promise<RemoteChat | null>;
  getMessage(id: string): Promise<RemoteMessage | null>;
  /** listMine() refresh, debounced to at most once every 30 s. */
  refreshLines(): Promise<void>;
  refreshAttention(): void;
  /** Called after a message.received is applied (I16 archive). */
  onReceived?(message: RemoteMessage): void;
}

export type IngestResult = 'applied' | 'duplicate' | 'ignored' | 'out_of_scope' | 'dropped' | 'deferred' | 'rejected';

/** Account-level signals that a new line may have arrived (C2): refresh, store nothing. */
const ACCOUNT_SIGNALS = new Set(['pre_order.fulfilled', 'pool.member_added']);

export async function ingestRaw(raw: string, deps: IngestDeps): Promise<IngestResult> {
  let event: WebhookEventBase;
  try {
    event = parseWebhookEvent(raw);
  } catch {
    log.warn('event rejected by the parser', { code: 'invalid_event' });
    return 'rejected';
  }
  return ingestEvent(event, raw, deps);
}

/**
 * Runs an event body held in inbox_events: a webhook after its 204, one left
 * from before, or one that was kept. The row goes only once the event has been
 * processed: it stays when the pipeline keeps it (again), and when it fails,
 * and the 60 s job runs it again (P-49, P-53). Never throws.
 */
export async function processStored(row: { event_id: string; body: string }, deps: IngestDeps): Promise<void> {
  try {
    if ((await ingestRaw(row.body, deps)) !== 'deferred') deps.store.deleteInboxEvent(row.event_id);
  } catch (e) {
    log.warn('stored event failed', { event_id: row.event_id, code: errCode(e) });
  }
}

export async function ingestEvent(event: WebhookEventBase, raw: string, deps: IngestDeps): Promise<IngestResult> {
  const { store } = deps;
  const e: EventLike = { ...(event as EventLike), created_at: stamp(event.created_at) };
  const type = event.event_type;
  if (store.isSeen(event.event_id)) return 'duplicate';
  log.info('event', { event_type: type, event_id: event.event_id });

  // Route by family with the SDK guards. Families the inbox does not use are
  // acknowledged and ignored, and none of their data is stored: trial.linked
  // carries a secret pairing code. call.* (O20) is not built.
  const used =
    isMessageEvent(event) || isReactionEvent(event) || isTypingIndicatorEvent(event) || isLineEvent(event) || isBindingEvent(event);
  if (!used) {
    markOnly(store, e);
    if (ACCOUNT_SIGNALS.has(type) && (isPreOrderEvent(event) || isPoolEvent(event))) {
      await deps.refreshLines().catch(() => undefined);
      return 'applied';
    }
    return 'ignored';
  }

  const lineId = lineIdOf(e);
  if (!lineId) {
    markOnly(store, e);
    return 'ignored';
  }
  if (!store.isKnownLine(lineId)) {
    await deps.refreshLines().catch(() => undefined);
    if (!store.isKnownLine(lineId)) {
      markOnly(store, e);
      log.info('event outside the known lines', { event_id: event.event_id, line_id: lineId });
      return 'out_of_scope';
    }
  }

  if (droppedByOwnedSince(store, e, lineId)) {
    markOnly(store, e);
    return 'dropped';
  }

  const facts: Facts = {};
  if (type.startsWith('message.')) {
    const data = messageData(e);
    if (!data) {
      markOnly(store, e);
      log.warn('event data failed the guards', { event_id: event.event_id, event_type: type });
      return 'ignored';
    }
    const fromDevice = type === 'message.sent' && data.origin === 'device';
    if (data.chat_id && !store.hasChat(data.chat_id) && (type === 'message.received' || fromDevice)) {
      facts.chat = await deps.getChat(data.chat_id).catch(() => null);
    }
    if (fromDevice) {
      const check = await deviceCopyCheck(store, data, deps, event.event_id, raw);
      if (check === 'deferred') return 'deferred';
      facts.deviceCopy = check === 'copy';
    }
  }

  const applied = store.tx(() => {
    if (!store.markSeen(e.event_id, type, e.created_at)) return null;
    const reduced = reduce(store, e, facts);
    const seen = new Set<string>();
    const logged: { seq: number; change: BusChange }[] = [];
    for (const change of reduced.changes) {
      const k = `${change.kind}:${change.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      logged.push({ seq: store.appendChange(change.kind, change.id), change });
    }
    return { reduced, logged };
  });
  if (!applied) return 'duplicate';

  for (const { seq, change } of applied.logged) deps.bus.publish({ type: 'change', seq, change });
  const { effects } = applied.reduced;
  if (effects.typing) deps.bus.publish({ type: 'typing', ...effects.typing });
  if (effects.refreshLines) void deps.refreshLines().catch(() => undefined);
  if (effects.refreshAttention) deps.refreshAttention();
  if (type === 'message.received' && deps.onReceived) {
    const data = messageData(e);
    if (data) deps.onReceived(data.message);
  }
  // I12: device reports that waited for one of our messages to be sent.
  for (const id of effects.becameSent) {
    for (const row of store.eventsWaitingFor(id)) await processStored(row, deps);
  }
  return 'applied';
}

function markOnly(store: Store, e: EventLike): void {
  store.markSeen(e.event_id, e.event_type, e.created_at);
}

/**
 * I13. With `owned_since` set on the line: drop message.* created before it,
 * except message.received and device-typed message.sent; drop reaction.*
 * whose parent is not a stored message.
 */
function droppedByOwnedSince(store: Store, e: EventLike, lineId: string): boolean {
  const ownedSince = store.lineOwnedSince(lineId);
  if (!ownedSince) return false;
  if (e.event_type.startsWith('message.')) {
    const data = messageData(e);
    if (!data) return false;
    if (e.event_type === 'message.received') return false;
    if (e.event_type === 'message.sent' && data.origin === 'device') return false;
    return data.message.created_at < ownedSince;
  }
  if (e.event_type.startsWith('reaction.')) {
    const data = reactionData(e);
    return Boolean(data && !store.storedMessage(data.parent_message_id));
  }
  return false;
}

/**
 * I12 duplicate-copy check, for every device-typed message.sent whose `to`
 * and body match an API message of ours, whatever its status. If ours is not
 * yet sent, the event waits for it. Then getMessage(device message id): a 404
 * means the device message was a copy of ours. Any other failure decides
 * nothing: the event is kept, waiting for no message, and the 60 s job runs it
 * again. (No await between the status and the row: ours cannot become sent in
 * between, with nobody left to run the event.)
 */
async function deviceCopyCheck(store: Store, data: MessageEventData, deps: IngestDeps, eventId: string, raw: string): Promise<'copy' | 'not_copy' | 'deferred'> {
  const ours = store.apiCopiesOf(data.message.line_id, data.message.to, data.message.body);
  if (ours.length === 0) return 'not_copy';
  const waiting = ours.find((m) => m.status === 'queued' || m.status === 'scheduled');
  if (waiting) {
    store.keepEvent(eventId, raw, waiting.id);
    return 'deferred';
  }
  try {
    return (await deps.getMessage(data.message.id)) === null ? 'copy' : 'not_copy';
  } catch (e) {
    log.warn('device message not checked', { event_id: eventId, message_id: data.message.id, code: errCode(e) });
    store.keepEvent(eventId, raw, null);
    return 'deferred';
  }
}
