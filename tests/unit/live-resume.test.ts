import { describe, expect, it } from 'vitest';
import { liveStream } from '@/lib/live';
import type { Runtime } from '@/lib/runtime';
import { line, LINE, testDeps } from '../helpers/runtime';

/** P-28: what a browser that resumes the live channel gets. */
async function frames(changes: number, since: string | null): Promise<{ id: string | null; data: { type: string } | null }[]> {
  const { store, bus } = testDeps();
  store.saveLineList([line()]);
  store.tx(() => {
    for (let i = 0; i < changes; i += 1) store.appendChange('line', LINE);
  });
  const abort = new AbortController();
  const reader = liveStream(() => ({ store, bus }) as unknown as Runtime, since, abort.signal).getReader();
  let text = '';
  const decoder = new TextDecoder();
  for (;;) {
    const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 5))]);
    if (!chunk || chunk.done) break;
    text += decoder.decode(chunk.value);
  }
  abort.abort();
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((b) => ({ id: /^id: (.*)$/m.exec(b)?.[1] ?? null, data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? 'null') }))
    .slice(2); // retry, connection
}
const resync = (id: number) => [{ id: String(id), data: { type: 'resync' } }];

describe('a resume point', () => {
  it('exactly at the end: nothing', async () => {
    expect(await frames(10, '10')).toEqual([]);
  });

  it('past the end (another database): resync with the last id', async () => {
    expect(await frames(10, '11')).toEqual(resync(10));
    expect(await frames(10, '9'.repeat(400))).toEqual(resync(10));
    expect(await frames(0, '5')).toEqual(resync(0));
  });

  it('2,000 changes behind: all of them; one more: resync', async () => {
    const all = await frames(2_005, '5');
    expect([all.length, all[0]!.id, all.at(-1)!.id]).toEqual([2_000, '6', '2005']);
    expect(await frames(2_005, '4')).toEqual(resync(2_005));
  });
});
