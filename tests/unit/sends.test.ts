import { describe, expect, it } from 'vitest';
import { openDatabase } from '@/lib/store/db';
import { Store } from '@/lib/store/queries';
import { Bus } from '@/lib/events/bus';
import { cancelMessage, send } from '@/lib/inbox';
import { errorBody } from '@/lib/http';
import { BackendError, connectionError } from '@/lib/backend/errors';
import { ingestRaw } from '@/lib/events/ingest';
import type { InboxBackend, RemoteMessage } from '@/lib/backend/types';
import type { Runtime } from '@/lib/runtime';
import { chat, envelope, line, LINE, message, raw } from '../helpers/runtime';

/** A runtime around a fake backend: only the calls a send makes. */
function runtime(backend: Partial<InboxBackend>) {
  const store = new Store(openDatabase(null));
  store.saveLineList([line()]);
  store.upsertChat(chat());
  const bus = new Bus();
  const calls: { key: string; body: string | undefined; start: number; end?: number }[] = [];
  const rt = {
    env: { lineIds: [] },
    store,
    bus,
    backend: { listChats: async () => ({ items: [], next_cursor: null }), ...backend } as InboxBackend,
    publish: (changes: { kind: string; id: string }[]) => changes.forEach((c) => store.appendChange(c.kind, c.id)),
  } as unknown as Runtime;
  return { rt, store, calls };
}

const accepted = (id: string, key: string, extra: Partial<RemoteMessage> = {}) =>
  message({ id, metadata: { inbox_send_id: key }, queue_info: { queue_position: 0, is_new_contact: false }, ...extra });

describe('sends (P-40)', () => {
  it('a repeat with the same key and payload goes to iSnap with the same key; another payload with that key is refused', async () => {
    const keys: string[] = [];
    const { rt } = runtime({ send: async (_i, key) => (keys.push(key), accepted('msg_A0000000000000000000000001', key)) });
    const a = await send(rt, { key: 'draft-key-0001', chat_id: 'chat_TestChat00000000000000001', body: 'Hello' });
    const b = await send(rt, { key: 'draft-key-0001', chat_id: 'chat_TestChat00000000000000001', body: 'Hello' });
    expect(b.message.id).toBe(a.message.id);
    expect(keys).toEqual(['draft-key-0001', 'draft-key-0001']);
    await expect(send(rt, { key: 'draft-key-0001', chat_id: 'chat_TestChat00000000000000001', body: 'Edited' })).rejects.toMatchObject({ code: 'idempotency_conflict' });
  });

  it('refuses an email, an empty message, a long body and two files before calling iSnap', async () => {
    let called = 0;
    const { rt } = runtime({ send: async () => (called++, accepted('msg_x', 'k')) });
    await expect(send(rt, { key: 'key-email-001', line_id: LINE, to: 'someone@example.com', body: 'Hi' })).rejects.toMatchObject({ code: 'bad_request' });
    await expect(send(rt, { key: 'key-empty-001', line_id: LINE, to: '+12025550110', body: '  ' })).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(send(rt, { key: 'key-long-0001', line_id: LINE, to: '+12025550110', body: 'x'.repeat(5001) })).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(send(rt, { key: 'key-files-001', line_id: LINE, to: '+12025550110', attachments: ['att_1', 'att_2'] })).rejects.toMatchObject({ code: 'validation_failed' });
    expect(called).toBe(0);
  });

  it('serializes sends to one contact: the next starts after the previous resolved', async () => {
    const log: string[] = [];
    const { rt } = runtime({
      send: async (input, key) => {
        log.push(`start ${input.body}`);
        await new Promise((r) => setTimeout(r, input.body === 'first' ? 40 : 5));
        log.push(`end ${input.body}`);
        return accepted(`msg_${key.padEnd(25, '0').slice(0, 25)}`, key);
      },
    });
    await Promise.all([
      send(rt, { key: 'serial-key-01', chat_id: 'chat_TestChat00000000000000001', body: 'first' }),
      send(rt, { key: 'serial-key-02', chat_id: 'chat_TestChat00000000000000001', body: 'second' }),
    ]);
    expect(log).toEqual(['start first', 'end first', 'start second', 'end second']);
  });

  it('matches events that arrived before the 202 by metadata.inbox_send_id, and keeps the 202 queue_info', async () => {
    const id = 'msg_Early0000000000000000001';
    const { rt, store } = runtime({});
    rt.backend.send = async (_i, key) => {
      // An event for the message lands before the 202 returns.
      const deps = { store, bus: rt.bus, getChat: async () => null, getMessage: async () => null, refreshLines: async () => undefined, refreshAttention: () => undefined };
      await ingestRaw(raw(envelope('message.sent', { message: message({ id, status: 'sent', sent_at: '2026-12-01T10:00:02Z', metadata: { inbox_send_id: key } }) })), deps);
      return accepted(id, key, { status: 'queued', queue_info: { queue_position: 2, is_new_contact: true } });
    };
    const r = await send(rt, { key: 'early-key-001', chat_id: 'chat_TestChat00000000000000001', body: 'Hello' });
    const stored = store.storedMessage(id)!;
    expect(stored.status).toBe('sent');
    expect(stored.queue_info?.queue_position).toBe(2);
    expect(stored.inbox_send_id).toBe('early-key-001');
    expect(r.message.id).toBe(id);
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 1 });
  });

  it('no answer from iSnap (connection, timeout, deadline abort) is an unknown outcome: kind connection', async () => {
    const { rt } = runtime({ send: async () => Promise.reject(connectionError('timeout')) });
    const err = await send(rt, { key: 'conn-key-0001', chat_id: 'chat_TestChat00000000000000001', body: 'Hi' }).catch((e) => e);
    const { body, status } = errorBody(err);
    expect(status).toBe(504);
    expect(body.error).toMatchObject({ kind: 'connection', code: 'timeout' });
  });

  it('a retry refused with line_not_active looks for the first attempt before saying it failed', async () => {
    let attempt = 0;
    const found = accepted('msg_Found0000000000000000001', 'retry-key-001');
    const { rt } = runtime({
      send: async () => {
        attempt += 1;
        if (attempt === 1) throw connectionError();
        throw new BackendError({ status: 403, code: 'line_not_active' });
      },
      listMessages: async (q) => (q.contact === '+12025550110' ? { items: [found], next_cursor: null } : { items: [], next_cursor: null }),
    });
    await expect(send(rt, { key: 'retry-key-001', chat_id: 'chat_TestChat00000000000000001', body: 'Hi' })).rejects.toMatchObject({ kind: 'connection' });
    const r = await send(rt, { key: 'retry-key-001', chat_id: 'chat_TestChat00000000000000001', body: 'Hi' });
    expect(r.message.id).toBe('msg_Found0000000000000000001');
  });

  it('looks from 60 s before the first attempt with the key, however late the retry is (P-42)', async () => {
    let now = Date.parse('2026-12-01T10:00:00.000Z');
    const store = new Store(openDatabase(null), () => now);
    store.saveLineList([line()]);
    store.upsertChat(chat());
    const since: (string | undefined)[] = [];
    const answers = [connectionError(), connectionError('timeout'), new BackendError({ status: 403, code: 'line_not_active' })];
    const { rt } = runtime({
      send: async () => {
        throw answers.shift();
      },
      listMessages: async (q) => (since.push(q.since), { items: [accepted('msg_Found0000000000000000002', 'retry-key-002')], next_cursor: null }),
    });
    const late = { ...rt, store } as Runtime;
    const draft = { key: 'retry-key-002', chat_id: 'chat_TestChat00000000000000001', body: 'Hi' };
    for (const minutes of [0, 10]) {
      now += minutes * 60_000;
      await expect(send(late, draft)).rejects.toMatchObject({ kind: 'connection' });
    }
    now += 20 * 60_000;
    expect((await send(late, draft)).message.id).toBe('msg_Found0000000000000000002');
    expect(since).toEqual(['2026-12-01T09:59:00.000Z']);
  });
});

describe('a cancel that comes too late (P-46)', () => {
  const id = 'msg_Late00000000000000000001';
  const late = new BackendError({ status: 409, code: 'too_late_to_cancel' });
  const cancel = (reread: () => Promise<RemoteMessage | null>) => {
    const { rt, store } = runtime({ cancel: async () => Promise.reject(late), getMessage: reread });
    return { store, answer: cancelMessage(rt, id) };
  };

  it('answers the 409 when the message cannot be read again, whatever the reason', async () => {
    for (const reread of [async () => null, async () => Promise.reject(connectionError('timeout')), async () => Promise.reject(new BackendError({ status: 503, code: 'internal_error' }))]) {
      await expect(cancel(reread).answer).rejects.toBe(late);
    }
  });

  it('stores the copy that was read and answers the 409; a copy that is cancelled is a success', async () => {
    const sent = cancel(async () => message({ id, status: 'sent', sent_at: '2026-12-01T10:00:02Z' }));
    await expect(sent.answer).rejects.toBe(late);
    expect(sent.store.storedMessage(id)?.status).toBe('sent');
    expect((await cancel(async () => message({ id, status: 'cancelled' })).answer).status).toBe('cancelled');
  });
});
