import { describe, expect, it } from 'vitest';
import { mergeMessage } from '@/lib/events/status';
import { messageFromRemote } from '@/lib/events/map';
import { message } from '../helpers/runtime';
import type { MessageView } from '@/lib/view';

const view = (extra: Parameters<typeof message>[0]) => messageFromRemote(message(extra));
const chain = (...snaps: MessageView[]) => snaps.reduce<MessageView | null>((prev, s) => mergeMessage(prev, { ...s, id: snaps[0]!.id }), null)!;

describe('status merge (§4.6.3)', () => {
  const t = (m: number) => `2026-12-01T10:0${m}:00Z`;

  it('keeps delivered when sent arrives after it', () => {
    const base = view({});
    const delivered = { ...base, status: 'delivered' as const, delivered_at: t(2) };
    const sent = { ...base, status: 'sent' as const, sent_at: t(1) };
    const m = chain(base, delivered, sent);
    expect(m.status).toBe('delivered');
    expect(m.sent_at).toBe(t(1));
    expect(m.delivered_at).toBe(t(2));
  });

  it('accepts read with delivered_at null', () => {
    const base = view({});
    const m = chain(base, { ...base, status: 'read', read_at: t(3), delivered_at: null });
    expect(m.status).toBe('read');
    expect(m.delivered_at).toBeNull();
  });

  it('stays failed after a late sent', () => {
    const base = view({});
    const m = chain(base, { ...base, status: 'failed', failed_at: t(2), error_code: 'no_terminal_ack' }, { ...base, status: 'sent', sent_at: t(1) });
    expect(m.status).toBe('failed');
    expect(m.error_code).toBe('no_terminal_ack');
  });

  it('treats a set failed_at as failed even when the snapshot says sent', () => {
    const base = view({});
    const m = chain(base, { ...base, status: 'sent', sent_at: t(1), failed_at: t(2) });
    expect(m.status).toBe('failed');
  });

  it('keeps cancelled final', () => {
    const base = view({ status: 'scheduled' });
    const m = chain(base, { ...base, status: 'cancelled', cancelled_at: t(1) }, { ...base, status: 'queued' }, { ...base, status: 'sent', sent_at: t(2) });
    expect(m.status).toBe('cancelled');
  });

  it('moves between scheduled and queued both ways before sent', () => {
    const base = view({ status: 'queued' });
    expect(chain(base, { ...base, status: 'scheduled' }).status).toBe('scheduled');
    expect(chain(base, { ...base, status: 'scheduled' }, { ...base, status: 'queued' }).status).toBe('queued');
  });

  it('drops the numbers of a hold when its reason changes, and keeps them while it stays', () => {
    const budget = view({ status: 'scheduled', schedule_reason: 'unengaged_budget', reason_detail: { used: 20, limit: 20, resets_at: t(5) } });
    const held = (reason: string) => view({ status: 'scheduled', schedule_reason: reason, reason_detail: null });
    expect(chain(budget, held('unengaged_budget')).reason_detail).toMatchObject({ used: 20, limit: 20 });
    expect(chain(budget, held('line_protect'))).toMatchObject({ schedule_reason: 'line_protect', reason_detail: null });
  });

  it('priority ends when a newer answer says false, and never comes back', () => {
    const on = view({ priority: true });
    const off = view({ priority: false });
    expect(chain(on, on).priority).toBe(true);
    expect(chain(on, off).priority).toBe(false);
    expect(chain(on, off, on).priority).toBe(false); // the last one is an older snapshot, arriving late
  });

  it('never clears a timestamp', () => {
    const base = view({});
    const m = chain(base, { ...base, status: 'sent', sent_at: t(1) }, { ...base, status: 'sent', sent_at: null });
    expect(m.sent_at).toBe(t(1));
  });

  it('keeps the 202 queue_info: events always carry null', () => {
    const base = { ...view({}), queue_info: { queue_position: 2, is_new_contact: true } };
    const m = mergeMessage(base, { ...view({}), id: base.id, status: 'sent', sent_at: t(1), queue_info: null });
    expect(m.queue_info?.queue_position).toBe(2);
  });

  it('keeps inbound messages delivered: read exists only for outbound', () => {
    const base = view({ direction: 'inbound', status: 'delivered' });
    const m = chain(base, { ...base, status: 'read', read_at: t(4) });
    expect(m.status).toBe('delivered');
    expect(m.read_at).toBe(t(4));
  });
});
