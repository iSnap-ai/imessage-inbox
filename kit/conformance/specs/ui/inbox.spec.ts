import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { APIRequestContext, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { expect, resetDemo, test } from '../../lib/conformance.ts';

/**
 * The inbox in a browser, in demo mode only: fictional data, no network call
 * to iSnap, DEMO_AUTOPLAY=false and a fixed seed (kit/demo). Each test starts
 * from the seed (POST /api/demo reset). Projects desktop (1440 px) and mobile
 * (390 px).
 */
const FLOOR_PLAN = fileURLToPath(new URL('../../fixtures/floor-plan.png', import.meta.url));

const AVERY = '+12025550110'; // iPhone line, iMessage
const BLAKE = '+12025550111'; // iPhone line, SMS contact
const CASEY = '+12025550112'; // Android line
const JORDAN = '+12025550115'; // held messages
const RILEY = '+12025550117'; // failed message, files
const GROUP = '+12025550113';
const EMAIL = 'finley@example.com';

type Chat = { id: string; contact_handle: string; is_group: boolean; line_id: string; unread: number };

async function chats(request: APIRequestContext): Promise<Chat[]> {
  return (await (await request.get('/api/chats')).json()).items;
}

async function chatId(request: APIRequestContext, handle: string, group = false): Promise<string> {
  const c = (await chats(request)).find((x) => x.contact_handle === handle && x.is_group === group);
  if (!c) throw new Error(`no chat for ${handle}`);
  return c.id;
}

async function lineId(request: APIRequestContext, phone: string): Promise<string> {
  const lines = (await (await request.get('/api/lines')).json()) as { id: string; phone_number: string }[];
  return lines.find((l) => l.phone_number === phone)!.id;
}

async function openChat(page: Page, request: APIRequestContext, handle: string, group = false) {
  const id = await chatId(request, handle, group);
  await page.goto(`/inbox/${id}`);
  await expect(page.locator('[data-message-id]').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  return id;
}

/**
 * Holds the page's first `/api/live` request back for `ms`, so whatever the
 * page loads and changes first happens before the live channel connects.
 * Resolves once the channel has answered and had a moment to subscribe.
 */
async function slowLive(page: Page, ms: number): Promise<() => Promise<void>> {
  let first = true;
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/live');
  await page.route(
    (url) => url.pathname === '/api/live',
    async (route) => {
      if (first) {
        first = false;
        await new Promise((r) => setTimeout(r, ms));
      }
      await route.continue();
    },
  );
  return async () => {
    await answered;
    await page.waitForTimeout(300);
  };
}

const bubble = (page: Page, text: string) => page.locator('[data-message-id]').filter({ hasText: text });
const composer = (page: Page) => page.getByRole('textbox', { name: /^Message/ });

/** Types and sends. On touch screens Enter adds a line, so the Send button is used everywhere. */
async function sendText(page: Page, text: string) {
  await composer(page).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

test.beforeEach(async ({ request }) => {
  await resetDemo(request);
});

test('1. the inbox opens with the demo banner and the conversation list', async ({ page }) => {
  await page.goto('/inbox');
  await expect(page.getByText('Demo mode: fictional data, nothing is sent.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Conversation list' }).getByRole('link')).toHaveCount(14);
  await expect(page.getByRole('link', { name: /Avery Example/ })).toBeVisible();
});

test('2. opening a chat clears local unread and sends one read receipt', async ({ page, request }) => {
  const id = await chatId(request, AVERY);
  expect((await chats(request)).find((c) => c.id === id)!.unread).toBe(1);
  await openChat(page, request, AVERY);
  await expect.poll(async () => (await chats(request)).find((c) => c.id === id)!.unread).toBe(0);
  await page.waitForTimeout(500);
  const calls = (await (await request.get('/api/demo')).json()).calls as { op: string; id: string }[];
  expect(calls.filter((c) => c.op === 'chats.markRead' && c.id === id)).toHaveLength(1);
});

test('3. a sent message goes to Read with one receipt; an SMS chat stops at Sent with "Went as SMS"', async ({ page, request }) => {
  await openChat(page, request, AVERY);
  await sendText(page, 'Is 3:30 PM better for you?');
  await expect(bubble(page, 'Is 3:30 PM better for you?')).toBeVisible();
  await expect(page.locator('[data-receipt]')).toHaveText(/^Read /);
  await expect(page.locator('[data-receipt]')).toHaveCount(1);

  await openChat(page, request, BLAKE);
  await sendText(page, 'Here is the parking code: 4321');
  const sms = bubble(page, 'Here is the parking code: 4321');
  await expect(sms.getByText('Went as SMS')).toBeVisible();
  await expect(page.locator('[data-receipt]')).toHaveText('Sent');
  await page.waitForTimeout(1500);
  await expect(page.locator('[data-receipt]')).toHaveText('Sent');
});

test('4. an inbound reply appears live, with the contact name', async ({ page, request }) => {
  await openChat(page, request, AVERY);
  const before = await page.locator('[data-message-id]').count();
  await page.getByRole('button', { name: 'Simulate a reply' }).click();
  await expect.poll(() => page.locator('[data-message-id]').count()).toBe(before + 1);
  await expect(page.locator('header').getByRole('heading', { name: 'Avery Example' })).toBeVisible();
});

test('5. tapbacks: add, change, remove; disabled on an SMS message', async ({ page, request }) => {
  await openChat(page, request, AVERY);
  const target = bubble(page, 'Thanks! Quick question about parking.');
  await target.getByRole('button', { name: 'Message actions' }).click();
  await page.getByRole('menuitemcheckbox', { name: /^Love/ }).click();
  await expect(target.locator('[title="You: Love"]')).toBeVisible();
  await target.getByRole('button', { name: 'Message actions' }).click();
  await page.getByRole('menuitemcheckbox', { name: /^Laugh/ }).click();
  await expect(target.locator('[title="You: Laugh"]')).toBeVisible();
  await target.getByRole('button', { name: 'Message actions' }).click();
  await page.getByRole('menuitem', { name: 'Remove reaction' }).click();
  await expect(target.locator('[title^="You:"]')).toHaveCount(0);

  await openChat(page, request, BLAKE);
  const sms = bubble(page, 'Can you text me the address?');
  await sms.getByRole('button', { name: 'Message actions' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: /^Love/ })).toBeDisabled();
  await expect(page.getByRole('menu').getByText('Reactions work only on iMessage messages.')).toBeVisible();
});

test('6. held messages: the quiet-hours sentence, Cancel returns the words; followup_backoff waits for a reply', async ({ page, request }) => {
  await openChat(page, request, JORDAN);
  const held = bubble(page, 'Are you still interested in the spring dates?');
  await expect(held.getByText("Held for quiet hours in the recipient's time.")).toBeVisible();
  await expect(bubble(page, 'One last note from us').getByText('Waits for the contact to reply.')).toBeVisible();
  await held.getByRole('button', { name: 'Cancel' }).click();
  await expect(held.getByText('Cancelled')).toBeVisible();
  await expect(composer(page)).toHaveValue('Are you still interested in the spring dates?');
  // Words returned by Cancel are not typing: no typing indicator goes out.
  await page.waitForTimeout(500);
  const calls = (await (await request.get('/api/demo')).json()).calls as { op: string }[];
  expect(calls.filter((c) => c.op === 'chats.typingStart')).toHaveLength(0);
});

test('7. a failed message shows its reason, and Send again creates a new message', async ({ page, request }) => {
  await openChat(page, request, RILEY);
  const failed = bubble(page, 'Got it, thank you! I will review it tonight.');
  const firstId = await failed.getAttribute('data-message-id');
  await failed.getByRole('button', { name: 'Not delivered' }).click();
  await expect(failed.getByText('Unknown: the device took it and never reported. It may have been delivered.')).toBeVisible();
  await failed.getByRole('button', { name: 'Send again' }).click();
  await expect(failed.getByText('Send it again anyway?')).toBeVisible();
  await failed.getByRole('button', { name: 'Send again' }).click();
  await expect(bubble(page, 'Got it, thank you! I will review it tonight.')).toHaveCount(2);
  const ids = await bubble(page, 'Got it, thank you! I will review it tonight.').evaluateAll((els) => els.map((e) => e.getAttribute('data-message-id')));
  expect(new Set(ids).size).toBe(2);
  expect(ids).toContain(firstId);
});

test('8. group and email-handle chats are read-only, with a reason', async ({ page, request }) => {
  await openChat(page, request, GROUP, true);
  await expect(page.locator('[data-read-only]')).toHaveText('iSnap does not send to group chats.');
  await openChat(page, request, EMAIL);
  await expect(page.locator('[data-read-only]')).toHaveText('iSnap can only send to phone numbers.');
});

test('9. inbound-only line: the "write first" note, then the 403 sentence with Edit and Discard', async ({ page, request }) => {
  const inbound = await lineId(request, '+12025550104');
  await page.goto(`/new?line=${inbound}`);
  await page.getByLabel('To', { exact: true }).fill('(202) 555-0150');
  await expect(page.getByText('This line can only answer people who wrote to it first. iSnap refuses the send if this person never wrote.')).toBeVisible();
  await sendText(page, 'Hello! Following up on your inquiry.');
  const alert = page.locator('[data-pending="failed"]').getByRole('alert');
  await expect(alert).toContainText('This line can only answer people who wrote to it first.');
  await expect(alert.getByRole('button', { name: 'Edit' })).toBeVisible();
  await expect(alert.getByRole('button', { name: 'Discard' })).toBeVisible();
  await expect(alert.getByRole('button', { name: /Try again/ })).toHaveCount(0);
});

test('10. new conversation with lookup; an existing number opens the existing chat', async ({ page, request }) => {
  await page.goto('/new');
  await page.getByLabel('To', { exact: true }).fill('202 555 0150');
  await expect(page.locator('[data-lookup]')).toHaveText('Can receive iMessage');
  await page.getByLabel('To', { exact: true }).fill('202 555 0110');
  await expect(page).toHaveURL(new RegExp(`/inbox/${await chatId(request, AVERY)}`));
});

test('11. an image upload blocks Send until ready, then shows and downloads', async ({ page, request }) => {
  await openChat(page, request, AVERY);
  await page.getByTestId('attach').setInputFiles(FLOOR_PLAN);
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(page.locator('[data-attachment-status="uploading"]')).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(page.locator('[data-attachment-status="ready"]')).toBeVisible({ timeout: 20_000 });
  await expect(send).toBeEnabled();
  await send.click();
  const img = page.locator('[data-message-id] img[alt="floor-plan.png"]');
  await expect(img).toBeVisible();
  const src = await img.getAttribute('src');
  const file = await request.get(src!);
  expect(file.status()).toBe(200);
  expect(file.headers()['content-type']).toBe('image/png');
});

test('a file over the upload limit is refused at once, with the words for the server\'s refusal, and nothing is sent', async ({ page, request }) => {
  const max = 1_000;
  await page.route('**/api/app', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, app: { ...body.app, max_upload_bytes: max } } });
  });
  const posts: string[] = [];
  let refuse = false;
  await page.route('**/api/attachments', async (route) => {
    posts.push(route.request().method());
    if (!refuse) return route.fallback();
    await route.fulfill({ status: 413, json: { error: { status: 413, code: 'file_too_large', kind: 'app', trace_id: null, request_id: null, retry_after: null, issues: [] } } });
  });
  await openChat(page, request, AVERY);
  const attach = (bytes: number) => page.getByTestId('attach').setInputFiles({ name: 'clip.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(bytes, 7) });
  const chip = page.locator('[data-attachment-status]');
  await attach(max + 1);
  await expect(chip).toHaveAttribute('data-attachment-status', 'failed');
  const words = await chip.getByRole('status').innerText();
  expect(words).toMatch(/too large/);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  expect(posts, 'nothing was sent').toEqual([]);
  await chip.getByRole('button', { name: /^Remove/ }).click();

  refuse = true;
  await attach(max); // the limit itself goes to the server, which says no here
  await expect(chip).toHaveAttribute('data-attachment-status', 'failed');
  expect(posts).toEqual(['POST']);
  expect(await chip.getByRole('status').innerText()).toBe(words);
});

test('on a plain-http address, where browsers leave out some functions, sending, files and copying work', async ({ page, request }) => {
  // What such a page lacks (it is no secure context); 127.0.0.1 has it all.
  await page.addInitScript(() => {
    delete (Crypto.prototype as { randomUUID?: unknown }).randomUUID;
    delete (Navigator.prototype as { clipboard?: unknown }).clipboard;
    delete (Navigator.prototype as { mediaDevices?: unknown }).mediaDevices;
    document.addEventListener('copy', () => Object.assign(window, { copied: String((document.activeElement as HTMLTextAreaElement | null)?.value) }));
  });
  await openChat(page, request, AVERY);
  expect(await page.evaluate(() => [typeof crypto.randomUUID, typeof navigator.clipboard, typeof navigator.mediaDevices])).toEqual(['undefined', 'undefined', 'undefined']);
  for (const text of ['Over plain http', 'And once more']) {
    await sendText(page, text);
    await expect(bubble(page, text)).toBeVisible();
  }
  await page.getByTestId('attach').setInputFiles(FLOOR_PLAN);
  await expect(page.locator('[data-attachment-status="ready"]')).toBeVisible({ timeout: 20_000 });
  await bubble(page, 'And once more').getByRole('button', { name: 'Message actions' }).click();
  await page.getByRole('menuitem', { name: 'Copy text' }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { copied?: string }).copied)).toBe('And once more');
});

/** A thread of 20 such messages opens in well under a second; the limit leaves room for a slow machine. */
const LONG_THREAD_MS = 12_000;

test('long runs of punctuation after a link do not hold up the page', async ({ page, request }) => {
  test.setTimeout(120_000);
  const id = await chatId(request, AVERY);
  for (let i = 1; i <= 20; i += 1) {
    const sent = await request.post('/api/messages', { data: { key: randomUUID(), chat_id: id, body: `https://${'.'.repeat(4_980)}end${i}` } });
    expect(sent.status()).toBe(202);
  }
  const started = Date.now();
  await page.goto(`/inbox/${id}`);
  await expect(bubble(page, 'end20')).toBeVisible({ timeout: 60_000 });
  await composer(page).fill('Still quick');
  await expect(composer(page)).toHaveValue('Still quick');
  expect(Date.now() - started, 'ms until the thread takes typing').toBeLessThan(LONG_THREAD_MS);
});

test('characters that turn the direction of a text round are left out of a message and a file name', async ({ page, request }) => {
  const up = await request.post('/api/attachments', { multipart: { file: { name: 'invoice\u202Efdp.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') } } });
  expect(up.status()).toBe(201);
  const { attachmentId } = await up.json();
  await expect.poll(async () => (await (await request.get(`/api/attachments/${attachmentId}`)).json()).status, { timeout: 20_000 }).toBe('ready');
  const body = 'Look \u202Ehttps://example.com/moc.elpmaxe//:sptth \u2066now\u2069';
  const sent = await request.post('/api/messages', { data: { key: randomUUID(), chat_id: await chatId(request, AVERY), body, attachments: [attachmentId] } });
  expect(sent.status()).toBe(202);
  await openChat(page, request, AVERY);
  const shown = page.locator(`[data-message-id="${(await sent.json()).message.id}"]`);
  await expect(shown.locator('a[href="https://example.com/moc.elpmaxe//:sptth"]')).toHaveText('https://example.com/moc.elpmaxe//:sptth');
  await expect(shown).toContainText('invoicefdp.pdf');
  const all = await page.locator('body').innerText();
  expect(/[\u202A-\u202E\u2066-\u2069]/.test(all), 'a character that turns the direction round').toBe(false);
});

test('12. typing dots appear on the Android line only', async ({ page, request }) => {
  await openChat(page, request, CASEY);
  await page.getByRole('button', { name: 'Simulate a reply' }).click();
  await expect(page.getByRole('status', { name: 'Typing' })).toBeVisible();
  await openChat(page, request, AVERY);
  const before = await page.locator('[data-message-id]').count();
  await page.getByRole('button', { name: 'Simulate a reply' }).click();
  await expect.poll(() => page.locator('[data-message-id]').count()).toBe(before + 1);
  await expect(page.getByRole('status', { name: 'Typing' })).toHaveCount(0);
});

test('13. line switcher and line panel: health, inbound notes, attention, queue with cancel, quota', async ({ page, request }, info) => {
  const iphone = await lineId(request, '+12025550100');
  await page.goto('/inbox');
  if (info.project.name === 'mobile') await page.getByRole('combobox', { name: 'Line' }).selectOption(iphone);
  else await page.getByRole('navigation', { name: 'Lines' }).getByRole('link', { name: /\(202\) 555-0100/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`line=${iphone}`));
  await expect(page.getByRole('list', { name: 'Conversation list' }).getByRole('link')).toHaveCount(7);

  await page.goto(`/lines/${await lineId(request, '+12025550103')}`);
  await expect(page.getByText("Contacts' read receipts do not reach this line.")).toBeVisible();
  await expect(page.getByText("Contacts' typing does not reach this line.")).toBeVisible();
  await expect(page.getByText(/^Ends /)).toBeVisible();

  await page.goto(`/lines/${await lineId(request, '+12025550102')}`);
  await expect(page.getByText(/Needs attention: device degraded/)).toBeVisible();

  await page.goto(`/lines/${iphone}`);
  await expect(page.getByText('New contacts (24 h)')).toBeVisible();
  const row = page.locator('[data-queue-item]').filter({ hasText: 'Are you still interested' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Cancelled.' })).toBeVisible();
  await expect(page.locator('[data-queue-item]').filter({ hasText: 'Are you still interested' })).toHaveCount(0);
});

test('14. dropping the live channel shows "Reconnecting", then resyncs with no duplicate bubbles', async ({ page, request }) => {
  // Opened straight from its URL, with the channel slow to connect: it drops
  // before the browser has seen any change with an id (only the bare id), and
  // the reply sent meanwhile must still show once it is back.
  const connected = await slowLive(page, 1_500);
  await openChat(page, request, AVERY);
  await connected();
  await expect(page.locator('[data-connection="live"]')).toBeVisible();
  await page.evaluate(() => (window as unknown as { __inboxDropLive: () => void }).__inboxDropLive());
  await expect(page.locator('[data-connection="reconnecting"]')).toBeVisible();
  // A reply lands while the channel is down.
  await request.post('/api/demo', { data: { action: 'inbound', chat_id: await chatId(request, AVERY) } });
  await expect(page.locator('[data-connection="live"]')).toBeVisible({ timeout: 15_000 });
  await sendText(page, 'Back online check');
  await expect(page.locator('[data-receipt]')).toHaveText(/^Read /);
  const ids = await page.locator('[data-message-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-message-id')));
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.length).toBe(8);
});

test('15. no serious accessibility violations, and reduced motion is respected', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const path of ['/inbox', `/inbox/${await chatId(request, AVERY)}`, '/new', `/lines/${await lineId(request, '+12025550102')}`]) {
    await page.goto(path);
    await page.waitForTimeout(800);
    const results = await new AxeBuilder({ page }).analyze();
    const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => `${path}: ${v.id} at ${v.nodes.map((n) => `${n.target.join(' ')} [${n.any[0]?.message ?? ''}]`).join(' | ')}`)).toEqual([]);
  }
  await openChat(page, request, CASEY);
  await page.getByRole('button', { name: 'Simulate a reply' }).click();
  const dots = page.getByRole('status', { name: 'Typing' });
  await expect(dots).toBeVisible();
  const duration = await dots.locator('span').first().evaluate((el) => getComputedStyle(el).animationDuration);
  expect(parseFloat(duration)).toBeLessThan(0.01);
});

test.describe('QA fixes', () => {
  test('a message that arrives while its thread is open is read there', async ({ page, request }) => {
    // A first visit straight from the URL, with the live channel slow to
    // connect: the thread's open answers first, so the browser never gets the
    // patch that clears the unread count, and must still read the reply.
    const connected = await slowLive(page, 1_500);
    const id = await openChat(page, request, AVERY);
    const reads = async () => (await (await request.get('/api/demo')).json()).calls.filter((c: { op: string; id: string }) => c.op === 'chats.markRead' && c.id === id).length;
    await expect.poll(reads).toBe(1);
    await expect(page.locator(`[data-chat-row="${id}"]`).getByLabel(/unread/i)).toHaveCount(0);
    await connected();
    await page.getByRole('button', { name: 'Simulate a reply' }).click();
    await expect.poll(reads).toBe(2);
    await expect.poll(async () => (await chats(request)).find((c) => c.id === id)!.unread).toBe(0);
  });

  test('message search shows stored messages even when no chat name matches', async ({ page }) => {
    await page.goto('/inbox');
    await page.getByRole('searchbox', { name: 'Search conversations' }).fill('parking');
    await expect(page.locator('[data-search-hit]').filter({ hasText: 'Quick question about parking' })).toBeVisible();
    await expect(page.getByText('No conversation matches', { exact: true })).toHaveCount(0);
  });

  test('new conversation: demo wording, and one warning for an email address', async ({ page }) => {
    await page.goto('/new');
    await expect(page.getByText(/^Demo mode: nothing is sent\./)).toBeVisible();
    await page.getByLabel('To', { exact: true }).fill(EMAIL);
    await expect(page.getByText('iSnap can only send to phone numbers.')).toHaveCount(1);
  });

  test('line panel: quiet hours across midnight, queue positions in words', async ({ page, request }) => {
    await page.goto(`/lines/${await lineId(request, '+12025550100')}`);
    await expect(page.getByText(/^22:00 to 7:00 \(9 hours with no sending\)/)).toBeVisible();
    await expect(page.locator('[data-queue-item]').first()).toBeVisible();
    await expect(page.locator('[data-queue-item]').filter({ hasText: '· #0' })).toHaveCount(0);
  });

  test('shared line: a released number is not shown as the current one', async ({ page, request }) => {
    await openChat(page, request, '+12025550122');
    await expect(page.locator('header').getByText('Number released: the next message gets a number')).toBeVisible();
    await expect(page.locator('header').getByText(/^via /)).toHaveCount(0);
  });

  test('phone: the line panel is reachable, and a thread opens at its newest message', async ({ page, request }, info) => {
    test.skip(info.project.name !== 'mobile', 'phone layout');
    const iphone = await lineId(request, '+12025550100');
    await page.goto('/inbox');
    await page.getByRole('combobox', { name: 'Line' }).selectOption(iphone);
    await page.getByRole('link', { name: 'Line details' }).click();
    await expect(page).toHaveURL(new RegExp(`/lines/${iphone}`));
    await expect(page.getByText('New contacts (24 h)')).toBeVisible();

    // The lines (from /api/app) arrive after the messages: the composer then
    // appears under the thread and shrinks it, and files load after the first
    // scroll. The thread keeps itself at its newest message.
    await page.route(
      (url) => url.pathname === '/api/app',
      async (route) => {
        await new Promise((r) => setTimeout(r, 1_000));
        await route.continue();
      },
    );
    await openChat(page, request, RILEY);
    await expect(composer(page)).toBeVisible();
    const gap = () =>
      page.getByLabel('Messages').evaluate((el) => {
        const s = el.parentElement!;
        return s.scrollHeight - s.scrollTop - s.clientHeight;
      });
    await expect.poll(gap, { timeout: 5_000 }).toBeLessThan(4);
  });
});

test.describe('optional features', { tag: '@optional:webhook_admin' }, () => {
  test('webhook admin actions show only when /api/app lists webhook_admin', async ({ page }) => {
    await page.goto('/settings/webhooks');
    await expect(page.getByRole('button', { name: 'Replay' })).toBeVisible();

    // A server without the feature: the same page, with no action buttons.
    await page.route('**/api/app', async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.app.features = body.app.features.filter((f: string) => f !== 'webhook_admin');
      await route.fulfill({ response: res, json: body });
    });
    await page.reload();
    await expect(page.getByRole('cell', { name: 'message.received' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('button', { name: 'Replay' })).toHaveCount(0);
  });
});
