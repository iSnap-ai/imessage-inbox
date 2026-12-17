/**
 * Demo-mode screenshots for the README and docs (npm run screenshots).
 * Fictional data only: the demo seed, fixed by DEMO_SEED. Writes
 * docs/screenshots/{inbox,thread,held-failed,line-panel,mobile}-{light,dark}.png.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const OUT = 'docs/screenshots';

async function chatId(request: APIRequestContext, handle: string): Promise<string> {
  const items = (await (await request.get('/api/chats')).json()).items as { id: string; contact_handle: string; is_group: boolean }[];
  return items.find((c) => c.contact_handle === handle && !c.is_group)!.id;
}

async function lineId(request: APIRequestContext, phone: string): Promise<string> {
  const lines = (await (await request.get('/api/lines')).json()) as { id: string; phone_number: string }[];
  return lines.find((l) => l.phone_number === phone)!.id;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(900);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme}`, () => {
    test.use({ colorScheme: scheme });

    test.beforeEach(async ({ request }) => {
      expect((await request.post('/api/demo', { data: { action: 'reset' } })).ok()).toBe(true);
    });

    test(`inbox, thread, held, line panel (${scheme})`, async ({ page, request }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/inbox');
      await settle(page);
      await page.screenshot({ path: `${OUT}/inbox-${scheme}.png` });

      await page.goto(`/inbox/${await chatId(request, '+12025550110')}`);
      await settle(page);
      await page.screenshot({ path: `${OUT}/thread-${scheme}.png` });

      await page.goto(`/inbox/${await chatId(request, '+12025550115')}`);
      await settle(page);
      await page.screenshot({ path: `${OUT}/held-failed-${scheme}.png` });

      await page.goto(`/lines/${await lineId(request, '+12025550102')}`);
      await settle(page);
      await page.screenshot({ path: `${OUT}/line-panel-${scheme}.png` });
    });

    test(`phone (${scheme})`, async ({ page, request }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/inbox/${await chatId(request, '+12025550117')}`);
      await settle(page);
      await page.getByRole('button', { name: 'Not delivered' }).click();
      await page.getByLabel('Messages').evaluate((el) => el.parentElement?.scrollTo(0, el.parentElement.scrollHeight));
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${OUT}/mobile-${scheme}.png` });
    });
  });
}
