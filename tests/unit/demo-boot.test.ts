import { describe, expect, it } from 'vitest';
import { getRuntime } from '@/lib/runtime';
import { startJobs } from '@/lib/sync/jobs';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('demo boot', () => {
  it('loads lines, replays the seed through ingest and reconciles', async () => {
    const rt = getRuntime();
    startJobs(rt);
    for (let i = 0; i < 50 && !rt.store.getState('last_synced_at'); i += 1) await wait(20);
    rt.stopJobs?.();

    const lines = rt.store.lineViews();
    expect(lines).toHaveLength(6);
    const chats = rt.store.listChats({ limit: 100 }).items;
    expect(chats.length).toBe(14);
    const avery = chats.find((c) => c.contact_handle === '+12025550110')!;
    expect(avery.contact_name).toBe('Avery Example');
    expect(avery.unread).toBe(1);
    expect(chats.find((c) => c.contact_handle === '+12025550111')!.unread).toBe(0);
    const group = chats.find((c) => c.is_group)!;
    expect(group.unread).toBe(2);
    expect(rt.store.thread(group.id).items).toHaveLength(2);
    expect(rt.store.thread(avery.id).items.length).toBe(6);
    // The shared-line binding release was applied.
    expect(chats.some((c) => c.binding_released_at)).toBe(true);
    // The device-typed message on the BYOD Mac line is stored as such.
    const quinn = chats.find((c) => c.contact_handle === '+12025550118')!;
    expect(rt.store.thread(quinn.id).items.some((m) => m.origin === 'device')).toBe(true);
  });
});

describe('next_local_hour (BEHAVIOUR.md D-1)', () => {
  it('starts at the first whole UTC hour at or after the base time', async () => {
    const { nextLocalHour } = await import('@/lib/backend/demo/seed');
    const base = Date.UTC(2026, 11, 1, 13, 0, 0); // 08:00 in New York
    expect(nextLocalHour(8, 'America/New_York', base)).toBe('2026-12-01T13:00:00.000Z'); // on the hour: that hour
    expect(nextLocalHour(8, 'America/New_York', base + 1)).toBe('2026-12-02T13:00:00.000Z'); // just after: the next day
    expect(nextLocalHour(9, 'America/New_York', base - 1)).toBe('2026-12-01T14:00:00.000Z');
  });
});
