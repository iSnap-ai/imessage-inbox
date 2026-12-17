import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 3100);

/**
 * End-to-end runs use demo mode only: fictional data, no network call to
 * iSnap. `DEMO_AUTOPLAY=false` stops spontaneous inbound messages so runs are
 * deterministic; tests reset the demo between cases (POST /api/demo/reset).
 */
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'mobile',
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true },
    },
    {
      name: 'screenshots',
      testDir: 'scripts',
      testMatch: 'screenshots.ts',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `node scripts/next.mjs dev -p ${PORT}`,
    url: `http://localhost:${PORT}/api/app-health`,
    reuseExistingServer: !process.env.CI,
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
