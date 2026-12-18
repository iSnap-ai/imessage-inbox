import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ingestRaw, processStored } from '@/lib/events/ingest';
import { receiveWebhook } from '@/lib/webhook';
import { drainInbox } from '@/lib/sync/jobs';
import { applyRemoteMessage } from '@/lib/events/reducer';
import type { Runtime } from '@/lib/runtime';
import { BackendError } from '@/lib/backend/errors';
import type { MessageStatus } from '@/lib/view';
import type { RemoteMessage } from '@/lib/backend/types';
import { CHAT, chat, envelope, line, message, raw, testDeps } from '../helpers/runtime';

/**
 * Events that wait in inbox_events (kit/PORTING.md P-49, P-53): a message
 * typed on the device while one of ours with the same text is still queued,
 * or one that iSnap could not be asked about. Such a row leaves the table only
 * once its event has been processed.
 */
const SECRET = 'whsec_00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const AT = '2026-12-01T10:00:00.000Z';

/** A store with one queued message of ours, and the device's message with the same text, known to iSnap unless `found` says otherwise. */
async function setup(found: RemoteMessage | null | Error | undefined = undefined) {
  const t = testDeps({ getChat: async () => chat() });
  t.store.saveLineList([line()]);
  t.store.upsertChat(chat());
  const ours = message({ body: 'See you at 3' });
  await ingestRaw(raw(envelope('message.queued', { message: ours })), t.deps);
  const typed = message({ body: 'See you at 3', status: 'sent', sent_at: AT, queued_at: null });
  const answer = { now: found === undefined ? typed : found };
  let reads = 0;
  t.deps.getMessage = async () => {
    reads += 1;
    if (answer.now instanceof Error) throw answer.now;
    return answer.now;
  };
  const event = envelope('message.sent', { message: typed, chat_id: CHAT, origin: 'device' });
  const rt = { store: t.store, bus: t.bus, deps: t.deps } as unknown as Runtime;
  const rows = () => t.store.db.prepare('SELECT event_id, deferred_for FROM inbox_events').all();
  const shown = () => t.store.storedMessage(typed.id)?.origin ?? null;
  return { ...t, rt, ours, typed, event, answer, rows, shown, reads: () => reads };
}

/** A signed webhook, as iSnap sends it, received and then processed as the route does after its 204. */
async function webhook(t: Awaited<ReturnType<typeof setup>>, body = raw(t.event)): Promise<void> {
  const ts = String(Math.floor(Date.now() / 1000));
  const id = t.event.event_id;
  const signature = createHmac('sha256', Buffer.from(SECRET.slice('whsec_'.length), 'base64')).update(`${id}.${ts}.${body}`).digest('base64');
  const answer = receiveWebhook(body, new Headers({ 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${signature}` }), [SECRET], t.store);
  expect(answer.status).toBe(204);
  await processStored({ event_id: answer.eventId!, body }, t.deps);
}
const unavailable = () => new BackendError({ status: 503, code: 'service_unavailable' });

describe('a message typed on the device while ours with the same text is queued', () => {
  it('by webhook: its event waits, and shows up once ours is sent', async () => {
    const t = await setup();
    await webhook(t);
    expect(t.rows()).toEqual([{ event_id: t.event.event_id, deferred_for: t.ours.id }]);
    await drainInbox(t.rt); // ours is still queued: it stays
    expect(t.rows()).toHaveLength(1);
    await ingestRaw(raw(envelope('message.sent', { message: { ...t.ours, status: 'sent', sent_at: AT } })), t.deps);
    expect(t.shown()).toBe('device');
    expect(t.rows()).toEqual([]);
  });

  it('a stored body that the drain defers is not deleted either', async () => {
    const t = await setup();
    t.store.putInboxEvent(t.event.event_id, raw(t.event));
    await drainInbox(t.rt);
    expect(t.rows()).toEqual([{ event_id: t.event.event_id, deferred_for: t.ours.id }]);
  });

  it.each<[string, (t: Awaited<ReturnType<typeof setup>>) => void]>([
    ['sent, as a read of it says', (t) => void applyRemoteMessage(t.store, { ...t.ours, status: 'sent', sent_at: AT })],
    ['cancelled', (t) => void applyRemoteMessage(t.store, { ...t.ours, status: 'cancelled', cancelled_at: AT })],
    ['failed', (t) => void applyRemoteMessage(t.store, { ...t.ours, status: 'failed', failed_at: AT })],
    ['gone', (t) => t.store.deleteMessage(t.ours.id)],
  ])('ours is %s: the 60 s job runs the waiting event', async (_how, change) => {
    const t = await setup();
    await ingestRaw(raw(t.event), t.deps);
    change(t);
    await drainInbox(t.rt);
    expect(t.shown()).toBe('device');
    expect(t.rows()).toEqual([]);
  });

  it('the usual check decides then too: a 404 says it was the copy of ours', async () => {
    const t = await setup(null);
    await ingestRaw(raw(t.event), t.deps);
    applyRemoteMessage(t.store, { ...t.ours, status: 'cancelled', cancelled_at: AT });
    await drainInbox(t.rt);
    expect([t.shown(), t.rows(), t.reads()]).toEqual([null, [], 1]);
  });

  it('a failure while it is processed keeps it for the next job', async () => {
    const t = await setup();
    await ingestRaw(raw(t.event), t.deps);
    const put = t.store.putMessage.bind(t.store);
    t.store.putMessage = (m) => {
      if (m.id === t.typed.id) throw new Error('disk full');
      put(m);
    };
    expect(await ingestRaw(raw(envelope('message.sent', { message: { ...t.ours, status: 'sent', sent_at: AT } })), t.deps)).toBe('applied');
    expect(t.rows()).toHaveLength(1);
    t.store.putMessage = put;
    await drainInbox(t.rt);
    expect([t.shown(), t.rows()]).toEqual(['device', []]);
  });
});

describe('a device message iSnap could not be asked about', () => {
  const sent = (status: MessageStatus = 'sent') => async () => {
    const t = await setup(unavailable());
    applyRemoteMessage(t.store, { ...t.ours, status, sent_at: AT });
    return t;
  };
  const how: [string, (t: Awaited<ReturnType<typeof setup>>) => Promise<unknown>][] = [
    ['from the stream', (t) => ingestRaw(raw(t.event), t.deps)],
    ['by webhook', (t) => webhook(t)],
  ];

  it.each(how)('%s: kept, neither shown nor dropped, until iSnap answers', async (_source, arrive) => {
    const t = await sent()();
    await arrive(t);
    expect([t.shown(), t.rows()]).toEqual([null, [{ event_id: t.event.event_id, deferred_for: null }]]);
    await drainInbox(t.rt);
    expect([t.shown(), t.rows().length, t.reads()]).toEqual([null, 1, 2]);
    t.answer.now = t.typed;
    await drainInbox(t.rt);
    expect([t.shown(), t.rows()]).toEqual(['device', []]);
  });

  it('one that had waited for ours loses that mark, so the next job reads it again', async () => {
    const t = await setup(unavailable());
    await ingestRaw(raw(t.event), t.deps);
    await ingestRaw(raw(envelope('message.sent', { message: { ...t.ours, status: 'sent', sent_at: AT } })), t.deps);
    expect(t.rows()).toEqual([{ event_id: t.event.event_id, deferred_for: null }]);
    t.answer.now = null;
    await drainInbox(t.rt);
    expect([t.shown(), t.rows()]).toEqual([null, []]);
  });
});

describe('a save that fails once after the 204', () => {
  it('keeps the body, and the next job applies it', async () => {
    const t = await setup();
    const received = message({ direction: 'inbound', from: '+12025550110', to: '+12025550100', status: 'delivered', body: 'On my way' });
    const body = raw({ ...envelope('message.received', { message: received, chat_id: CHAT }), event_id: t.event.event_id });
    const put = t.store.putMessage.bind(t.store);
    t.store.putMessage = () => {
      throw new Error('disk full');
    };
    await webhook(t, body);
    expect(t.rows()).toHaveLength(1);
    t.store.putMessage = put;
    await drainInbox(t.rt);
    expect(t.store.storedMessage(received.id)?.body).toBe('On my way');
    expect(t.rows()).toEqual([]);
  });
});

describe('message.held', () => {
  it('records held_at on a message of ours that is already stored, and later snapshots keep it', async () => {
    const t = await setup();
    const held = { ...t.ours, status: 'scheduled', schedule_reason: 'quiet_hours' };
    await ingestRaw(raw(envelope('message.held', { message: held, held_at: '2026-12-01T10:01:00.000Z' })), t.deps);
    expect(t.store.messageView(t.ours.id)?.held_at).toBe('2026-12-01T10:01:00.000Z');
    applyRemoteMessage(t.store, held);
    await ingestRaw(raw(envelope('message.scheduled', { message: held })), t.deps);
    expect(t.store.messageView(t.ours.id)?.held_at).toBe('2026-12-01T10:01:00.000Z');
  });
});
