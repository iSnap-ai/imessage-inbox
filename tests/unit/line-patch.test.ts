import { describe, expect, it } from 'vitest';
import { getRuntime } from '@/lib/runtime';
import { updateLine } from '@/lib/inbox';
import { line } from '../helpers/runtime';

describe('PATCH /api/lines/{id}: owned_since', () => {
  const rt = getRuntime();
  rt.store.saveLineList([line()]);
  const id = line().id;

  it('refuses text that is not a date with 400 owned_since/invalid_date', async () => {
    await expect(updateLine(rt, id, { owned_since: 'last tuesday' })).rejects.toMatchObject({
      status: 400,
      code: 'validation_failed',
      issues: [{ path: 'owned_since', code: 'invalid_date' }],
    });
  });

  it('refuses a date that leaves the year 9999 once in UTC', async () => {
    await expect(updateLine(rt, id, { owned_since: '9999-12-31T23:59:59-05:00' })).rejects.toMatchObject({ status: 400, issues: [{ path: 'owned_since', code: 'invalid_date' }] });
  });

  it('stores a date in UTC with milliseconds, and null clears it', async () => {
    expect((await updateLine(rt, id, { owned_since: '2026-11-30T09:00:00-05:00' })).owned_since).toBe('2026-11-30T14:00:00.000Z');
    expect((await updateLine(rt, id, { owned_since: '2026-11-30' })).owned_since).toBe('2026-11-30T00:00:00.000Z');
    expect((await updateLine(rt, id, { owned_since: '2026-11-30T09:00' })).owned_since).toBe('2026-11-30T09:00:00.000Z');
    expect((await updateLine(rt, id, { owned_since: '2026-11-30T09:00:00.5' })).owned_since).toBe('2026-11-30T09:00:00.500Z');
    expect((await updateLine(rt, id, { owned_since: null })).owned_since).toBeNull();
  });
});
