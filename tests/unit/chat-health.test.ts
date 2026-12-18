import { describe, expect, it } from 'vitest';
import type { RemoteChat } from '@/lib/backend/types';
import { CHAT, chat, line, testDeps } from '../helpers/runtime';

/** iSnap's chat health also carries `rule`; the view's ChatHealth does not (view.schema.json, P-6, P-63). */
const VIEW = { status: 'at_risk', reason: 'no_reply_streak', unanswered_outbound: 2, last_inbound_at: '2026-11-20T10:00:00.000Z', last_outbound_at: '2026-12-01T10:00:00.000Z' };
const SENT = { ...VIEW, rule: 'chat-health/1', a_newer_field: 1 } as RemoteChat['health'];

function world() {
  const { store } = testDeps();
  store.saveLineList([line()]);
  return store;
}

describe('chat health', () => {
  it('stores and serves the fields of the view only', () => {
    const store = world();
    store.upsertChat(chat({ health: SENT }));
    expect(JSON.parse(String(store.chatRow(CHAT)!.health))).toEqual(VIEW);
    expect(store.chatView(CHAT)!.health).toEqual(VIEW);
    expect(store.listChats({}).items[0]!.health).toEqual(VIEW);
  });

  it('serves a row written with more fields without them', () => {
    const store = world();
    store.upsertChat(chat({ health: SENT }));
    store.db.prepare('UPDATE chats SET health = ? WHERE id = ?').run(JSON.stringify(SENT), CHAT);
    expect(store.chatView(CHAT)!.health).toEqual(VIEW);
  });

  it('is null when iSnap sends none', () => {
    const store = world();
    store.upsertChat(chat({ health: null }));
    expect(store.chatView(CHAT)!.health).toBeNull();
  });
});
