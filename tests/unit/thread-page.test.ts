import { describe, expect, it } from 'vitest';
import { BackendError } from '@/lib/backend/errors';
import { messageFromRemote } from '@/lib/events/map';
import { threadPage } from '@/lib/inbox';
import type { Runtime } from '@/lib/runtime';
import { CHAT, chat, line, message, testDeps } from '../helpers/runtime';

/** P-35: a person waits for this read, so it is an interactive one, and what is stored is shown when it fails. */
describe('opening a thread', () => {
  it.each([
    ['refused for 60 s', new BackendError({ status: 429, code: 'rate_limit_exceeded', retryAfter: 60 })],
    ['without an answer', new BackendError({ status: 0, code: 'timeout', kind: 'connection' })],
  ])('the read of more history %s: the stored messages, and more to come', async (_how, error) => {
    const { store, bus } = testDeps();
    store.saveLineList([line()]);
    store.upsertChat(chat());
    const stored = message({ body: 'Stored here', status: 'read' });
    store.putMessage(messageFromRemote(stored, CHAT));
    const options: unknown[] = [];
    const backend = { listMessages: async (_q: unknown, o: unknown) => (options.push(o), Promise.reject(error)), getMessage: async () => null };
    const page = await threadPage({ store, bus, backend, env: { lineIds: [] }, publish: () => undefined } as unknown as Runtime, CHAT, null);
    expect([page.items.map((m) => m.body), page.has_more]).toEqual([['Stored here'], true]);
    expect(options).toEqual([{ interactive: true }]);
  });
});
