import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DemoBackend } from '@/lib/backend/demo/backend';

/** Uses SMS, with a chat on the rented iPhone line: the send falls back. */
const SMS_CONTACT = '+12025550111';

/** D-19: in the demo a contact answers a message that went, never one that failed or was cancelled. */
describe('the demo reply', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  async function inboundAfter(failRate: number, o: { act?: (b: DemoBackend, id: string) => Promise<unknown>; to?: string; seed?: number } = {}) {
    const events: { event_type: string; data: { message?: { id: string; status: string } } }[] = [];
    const backend = new DemoBackend({ seed: o.seed ?? 1, speed: 1, autoplay: true, failRate });
    const source = backend.startEvents(async (raw) => void events.push(JSON.parse(raw)), () => undefined);
    await vi.advanceTimersByTimeAsync(2_000); // the boot's own events
    const lines = await backend.listLines();
    const iphone = lines.find((l) => l.phone_number === '+12025550100')!;
    const before = events.length;
    const sent = await backend.send({ line_id: iphone.id, to: o.to ?? '+12025550110', body: 'See you at 3' }, 'demo-reply-key', { inbox_send_id: 'demo-reply-key' });
    await o.act?.(backend, sent.id);
    await vi.advanceTimersByTimeAsync(12_000);
    source.stop();
    const after = events.slice(before);
    return { outcome: after.filter((e) => e.data.message?.id === sent.id).at(-1)?.data.message?.status, fallback: after.some((e) => e.event_type === 'message.fallback_triggered'), replies: after.filter((e) => e.event_type === 'message.received').length };
  }

  it('comes after a message that was read', async () => {
    expect(await inboundAfter(0)).toEqual({ outcome: 'read', fallback: false, replies: 1 });
  });

  it('does not come after a message that failed, as iMessage or after the fall back to SMS', async () => {
    expect(await inboundAfter(1)).toEqual({ outcome: 'failed', fallback: false, replies: 0 });
    // The first draw passes and the fall back fails: some seed gives that.
    const runs = [];
    for (let seed = 1; seed <= 12; seed += 1) runs.push(await inboundAfter(0.49, { seed, to: SMS_CONTACT }));
    const fellBack = runs.filter((r) => r.fallback && r.outcome === 'failed');
    expect(fellBack.length).toBeGreaterThan(0);
    expect(fellBack.map((r) => r.replies)).toEqual(fellBack.map(() => 0));
  });

  it('does not come after a message that was cancelled', async () => {
    expect(await inboundAfter(0, { act: (b, id) => b.cancel(id) })).toEqual({ outcome: 'cancelled', fallback: false, replies: 0 });
  });
});
