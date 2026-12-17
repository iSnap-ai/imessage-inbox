import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resetDemo } from '@/scripts/kit/vectors/http-run';
import { runHttpCase, type HttpCase } from '@/scripts/kit/vectors/http';

/** kit/vectors/http-cases.json, replayed in order through the route handlers and the proxy. */
describe('kit vectors: http-cases.json', () => {
  it('every request gets the recorded answer', { timeout: 60_000 }, async () => {
    await resetDemo();
    const { cases } = JSON.parse(readFileSync('kit/vectors/http-cases.json', 'utf8')) as { cases: HttpCase[] };
    for (const c of cases) expect(await runHttpCase(c), c.name).toEqual(c.expect);
  });
});
