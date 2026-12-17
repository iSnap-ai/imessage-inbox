import { describe, expect, it } from 'vitest';
import { openDatabase } from '@/lib/store/db';
import { Store } from '@/lib/store/queries';

describe('store clock', () => {
  it('stamps rows with the injected clock, in UTC with milliseconds', () => {
    const now = Date.parse('2026-12-01T10:00:00Z');
    const store = new Store(openDatabase(null), () => now);
    const seq = store.appendChange('chat', 'chat_Clock0000000000000000001');
    expect(store.db.prepare('SELECT at FROM change_log WHERE seq = ?').get(seq)).toEqual({ at: '2026-12-01T10:00:00.000Z' });
    store.markSeen('evt_Clock00000000000000000001', 'message.sent', '2026-12-01T09:59:59.000Z');
    expect(store.db.prepare('SELECT received_at, processed_at FROM events_seen').get()).toEqual({
      received_at: '2026-12-01T09:59:59.000Z',
      processed_at: '2026-12-01T10:00:00.000Z',
    });
  });

  it('defaults to the real clock', () => {
    const store = new Store(openDatabase(null));
    const before = Date.now();
    expect(Date.parse(store.iso())).toBeGreaterThanOrEqual(before);
  });
});
