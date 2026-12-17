import { readFileSync } from 'node:fs';
import { test as base, expect, type APIRequestContext } from '@playwright/test';

/**
 * Every spec imports `test` from here. Before each test it applies:
 * - the named skips of the repository under test (`conformance-skips.json`,
 *   passed by run.mjs as CONFORMANCE_SKIPS): `[{"test", "reason", "kit_problem"}]`,
 *   where `test` is the test's title, or its describe titles and title joined
 *   with " › ";
 * - the optional features: a test tagged `@optional:<name>` is skipped when
 *   `GET /api/app` does not list `<name>` in `app.features`.
 */
export interface Skip {
  test: string;
  reason: string;
  kit_problem: string;
}

const skips: Skip[] = process.env.CONFORMANCE_SKIPS ? (JSON.parse(readFileSync(process.env.CONFORMANCE_SKIPS, 'utf8')) as Skip[]) : [];

let features: Promise<string[] | null> | null = null;

/** `app.features` of the server, read once; null when /api/app cannot be read (for example without a session). */
function appFeatures(baseURL: string): Promise<string[] | null> {
  features ??= fetch(new URL('/api/app', baseURL))
    .then(async (res) => (res.ok ? ((await res.json()) as { app: { features?: unknown } }).app.features : null))
    .then((f) => (Array.isArray(f) ? f.filter((x): x is string => typeof x === 'string') : null))
    .catch(() => null);
  return features;
}

export const test = base.extend<{ conformance: void }>({
  conformance: [
    async ({ baseURL }, use, info) => {
      const path = info.titlePath.slice(1).join(' › ');
      const skip = skips.find((s) => s.test === info.title || s.test === path);
      if (skip) info.skip(true, `conformance-skips.json: ${skip.reason} (${skip.kit_problem})`);
      for (const tag of info.tags) {
        const name = /^@optional:(.+)$/.exec(tag)?.[1];
        if (!name) continue;
        const list = await appFeatures(baseURL!);
        if (list && !list.includes(name)) info.skip(true, `optional feature "${name}" is not in /api/app features`);
      }
      await use();
    },
    { auto: true },
  ],
});

export { expect };

/** The demo reset every demo test starts from (kit/PORTING.md P-65). */
export async function resetDemo(request: APIRequestContext): Promise<void> {
  const res = await request.post('/api/demo', { data: { action: 'reset' } });
  expect(res.ok(), `POST /api/demo reset answered ${res.status()}`).toBe(true);
}
