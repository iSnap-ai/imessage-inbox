import { describe, expect, it } from 'vitest';
import type { ISnapClient } from '@isnap/sdk';
import { pollFeed } from '@/lib/backend/isnap/feed';
import { ingestRaw } from '@/lib/events/ingest';
import { envelope, line, LINE, testDeps } from '../helpers/runtime';

/** P-57: the feed lists newest first; its events run oldest first, also those of one time. */
async function walk(items: { event_id: string; created_at: string }[], sink: (raw: string) => Promise<void>) {
  const client = { webhooks: { events: async function* () { yield* items; } } } as unknown as ISnapClient;
  return pollFeed(client, { isSeen: () => false, getState: () => null, setState: () => undefined, sink });
}

describe('the events feed (P-57)', () => {
  it('runs events oldest first, and those of the same time in the reverse order of the list', async () => {
    const ran: string[] = [];
    const list = [
      { event_id: 'f', created_at: '2026-12-01T10:00:02.000Z' },
      { event_id: 'e', created_at: '2026-12-01T10:00:01.000Z' },
      { event_id: 'd', created_at: '2026-12-01T10:00:01Z' }, // the same time in another form
      { event_id: 'c', created_at: '2026-12-01T12:00:01+02:00' },
      { event_id: 'a', created_at: '2026-12-01T09:59:59.000Z' },
      { event_id: 'b', created_at: '2026-12-01T10:00:00.500Z' }, // a list that is not quite in order
    ];
    expect(await walk(list, async (raw) => void ran.push((JSON.parse(raw) as { event_id: string }).event_id))).toBe(6);
    expect(ran).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('a line that went offline and came back in one second ends connected', async () => {
    const { store, deps } = testDeps();
    store.saveLineList([line()]);
    const at = '2026-12-01T10:00:00.000Z';
    const event = (type: string, n: number) => ({ ...envelope(type, { line: { id: LINE } }), event_id: `evt_Feed000000000000000000${n}`, created_at: at });
    await walk([event('line.connected', 2), event('line.offline', 1)], async (raw) => void (await ingestRaw(raw, deps)));
    expect(store.lineView(LINE)?.last_line_event).toBe('line.connected');
  });
});
