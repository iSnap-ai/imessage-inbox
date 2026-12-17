import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 3100);

/**
 * `npm run screenshots` only: demo-mode screenshots for the README and docs,
 * with fictional data and no network call to iSnap. The end-to-end and
 * conformance tests live in kit/conformance (npm run e2e, npm run conformance).
 */
export default defineConfig({
  testDir: 'scripts',
  testMatch: 'screenshots.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'screenshots', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `node scripts/next.mjs dev -p ${PORT}`,
    url: `http://localhost:${PORT}/api/app-health`,
    reuseExistingServer: true,
    timeout: 180_000,
    env: {
      INBOX_MODE: 'demo',
      DEMO_AUTOPLAY: 'false',
      DEMO_SEED: '1',
      DEMO_FAIL_RATE: '0',
      DEMO_SPEED: '3',
      NEXT_TELEMETRY_DISABLED: '1',
    },
  },
});
