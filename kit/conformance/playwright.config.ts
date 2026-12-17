import { defineConfig, devices } from '@playwright/test';

/**
 * The conformance suite. `run.mjs` starts the server under test, sets
 * E2E_BASE_URL and the suite's environment, and picks the projects:
 *
 * | Suite | Server environment                     | Projects                                    |
 * | demo  | demo mode, fixed seed, no autoplay     | desktop, mobile, api-schema, live, headers  |
 * | auth  | demo mode plus APP_PASSWORD            | auth                                        |
 * | live  | live mode against the fake iSnap       | live-smoke                                  |
 *
 * Without E2E_BASE_URL (the reference repository only), Playwright starts
 * the reference's production server itself: run `npm run build` first.
 */
const PORT = Number(process.env.E2E_PORT ?? 3100);
const baseURL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`;
const out = process.env.CONFORMANCE_OUTPUT ?? 'test-results/playwright';
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } };

export default defineConfig({
  testDir: 'specs',
  outputDir: out,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: `${out}-report` }]] : 'list',
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', testDir: 'specs/ui', use: desktop },
    { name: 'mobile', testDir: 'specs/ui', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true } },
    { name: 'api-schema', testMatch: 'api-schema.spec.ts', use: desktop },
    { name: 'live', testMatch: 'live.spec.ts', use: desktop },
    { name: 'headers', testMatch: 'headers.spec.ts', use: desktop },
    { name: 'auth', testMatch: 'auth.spec.ts', use: desktop },
    { name: 'live-smoke', testMatch: 'live-smoke.spec.ts', use: desktop },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `node scripts/next.mjs start -p ${PORT} -H 127.0.0.1`,
        cwd: '../..',
        url: `${baseURL}/api/app-health`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: { INBOX_MODE: 'demo', DEMO_AUTOPLAY: 'false', DEMO_SEED: '1', DEMO_FAIL_RATE: '0', DEMO_SPEED: '3', NEXT_TELEMETRY_DISABLED: '1' },
      },
});
