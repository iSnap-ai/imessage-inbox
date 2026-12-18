import { describe, expect, it } from 'vitest';
import { resetDemo } from '@/scripts/kit/vectors/http-run';
import { route } from '@/scripts/kit/router';
import { getRuntime } from '@/lib/runtime';

/** P-61 and D-34: a reset empties the same store, keeps the seq counting and draws the same ids. */
describe('demo reset', () => {
  it('keeps the change_log seq counting and the ids of the first boot', { timeout: 30_000 }, async () => {
    await resetDemo();
    const ids = async () => ((await (await route('GET', '/api/chats')).json()).items as { id: string }[]).map((c) => c.id).sort();
    const first = await ids();
    const lastBefore = getRuntime().store.lastSeq();
    await resetDemo();
    expect(await ids()).toEqual(first);
    const store = getRuntime().store;
    expect(store.changesSince(1)).toBe('too_old');
    expect(store.lastSeq()).toBeGreaterThan(lastBefore);
  });
});
