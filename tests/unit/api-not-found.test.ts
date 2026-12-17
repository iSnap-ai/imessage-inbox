import { describe, expect, it } from 'vitest';
import * as route from '@/app/api/[...path]/route';

describe('unknown /api paths', () => {
  it('answer the JSON error shape with 404 not_found for every method', async () => {
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const) {
      const res = await route[method]();
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toMatch(/^application\/json/);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({
        error: { status: 404, code: 'not_found', kind: 'app', trace_id: null, request_id: null, retry_after: null, issues: [] },
      });
    }
  });
});
