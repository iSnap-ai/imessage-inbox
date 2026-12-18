import { describe, expect, it } from 'vitest';
import type { AttentionEntry } from '@/lib/view';
import type { RemoteLine } from '@/lib/backend/types';
import { LINE, line, testDeps } from '../helpers/runtime';

/** P-6: what a row holds beyond the view's fields is not served, also in a row an earlier version wrote. */
describe('stored rows with fields the view does not have', () => {
  it('attention', () => {
    const { store } = testDeps();
    const entry: AttentionEntry = { line_id: LINE, phone_number: null, ownership: 'byod', since: null, reasons: ['offline'], detail_withheld: true };
    store.db.prepare('INSERT INTO attention (line_id, data) VALUES (?, ?)').run(LINE, JSON.stringify({ ...entry, added_later: 1 }));
    expect(store.attention()).toEqual([entry]);
    store.replaceAttention([{ ...entry, added_later: 1 } as AttentionEntry]);
    expect(store.attention()).toEqual([entry]);
  });

  it("a line's pending_variant and top_factors", () => {
    const { store } = testDeps();
    const variant = { inbound_only: true, effective_at: '2027-01-02T10:00:00.000Z' };
    store.saveLineList([line(LINE, { pending_variant: { ...variant, added_later: 1 }, health_score: { score: 1, band: 'low', top_factors: [{ id: 'x', label: 'X', added_later: 1 }] } } as unknown as Partial<RemoteLine>)]);
    expect(store.lineView(LINE)).toMatchObject({ pending_variant: variant });
    expect(JSON.stringify(store.lineView(LINE))).not.toContain('added_later');
  });
});
