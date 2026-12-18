import { describe, expect, it } from 'vitest';
import { waitingByReason } from '@/lib/backend/isnap/compat';

/** GET /v1/lines/{id}/queue: iSnap's list of {reason, count, next_at} becomes the view's {reason: count}. */
describe('waiting_by_reason', () => {
  it('converts iSnap list to an object', () => {
    expect(
      waitingByReason([
        { reason: 'quiet_hours', count: 3, next_at: '2026-12-01T13:00:00.000Z' },
        { reason: 'daily_limit', count: 1, next_at: null },
      ]),
    ).toEqual({ quiet_hours: 3, daily_limit: 1 });
  });

  it('is {} when none waits, null when absent, and skips entries that are not a reason and a count', () => {
    expect(waitingByReason([])).toEqual({});
    expect(waitingByReason(undefined)).toBeNull();
    expect(waitingByReason(null)).toBeNull();
    expect(waitingByReason([{ reason: 'quiet_hours' }, { count: 2 }, 'x', { reason: 'new_contact_cap', count: 2 }])).toEqual({ new_contact_cap: 2 });
  });

  it('keeps an object as it is', () => {
    expect(waitingByReason({ quiet_hours: 2 })).toEqual({ quiet_hours: 2 });
  });
});
