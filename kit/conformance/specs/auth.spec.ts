import { expect, test } from '../lib/conformance.ts';
import type { Page } from '@playwright/test';
import { multipart, padded, raw, type RawAnswer } from '../lib/contract.ts';
import { cacheProblem } from '../lib/headers.ts';

/**
 * Access with APP_PASSWORD set (kit/PORTING.md P-13 to P-21): the session
 * cookie, the 401 and the 307 to /login, the CSRF check before the session
 * check, the open paths, and the login page loading without a session.
 * Runs only when CONFORMANCE_PASSWORD (the server's APP_PASSWORD) is set.
 */
const PASSWORD = process.env.CONFORMANCE_PASSWORD ?? '';
const FOREIGN = 'https://elsewhere.example.com';

const cookies = (a: RawAnswer): string[] => {
  const v = a.headers['set-cookie'];
  return v === undefined ? [] : Array.isArray(v) ? v : [v];
};

async function signIn(baseURL: string): Promise<{ answer: RawAnswer; cookie: string }> {
  const answer = await raw(baseURL, 'POST', '/api/login', { 'content-type': 'application/json' }, JSON.stringify({ password: PASSWORD }));
  const set = cookies(answer).find((c) => c.startsWith('inbox_session='));
  return { answer, cookie: set ? set.split(';')[0]! : '' };
}

/** The demo's write log: what reached the (made-up) iSnap. */
async function calls(baseURL: string, cookie: string): Promise<unknown[]> {
  const a = await raw(baseURL, 'GET', '/api/demo', { cookie });
  expect(a.status, 'GET /api/demo').toBe(200);
  return (JSON.parse(a.body.toString('utf8')) as { calls: unknown[] }).calls;
}

async function signInOn(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test.describe('auth', () => {
  test.skip(!PASSWORD, 'needs CONFORMANCE_PASSWORD (the server must run with the same APP_PASSWORD)');

  test('without a session, /api answers 401 not_signed_in', async ({ baseURL }) => {
    for (const path of ['/api/app', '/api/chats', '/api/live', '/api/nothing-here']) {
      const a = await raw(baseURL!, 'GET', path, {});
      expect(a.status, path).toBe(401);
      expect(cacheProblem(a.headers['cache-control'] as string | undefined, 'no-store'), path).toBeNull();
      expect(JSON.parse(a.body.toString('utf8')).error, path).toMatchObject({ status: 401, code: 'not_signed_in', kind: 'app' });
    }
  });

  test('without a session, pages answer 307 to /login?next=<path>, with no query', async ({ baseURL }) => {
    for (const [path, next] of [
      ['/inbox', '%2Finbox'],
      ['/inbox/chat_x/y?view=all', '%2Finbox%2Fchat_x%2Fy'],
      ['/settings/webhooks', '%2Fsettings%2Fwebhooks'],
      ['/', '%2F'],
    ] as const) {
      const a = await raw(baseURL!, 'GET', path, {});
      expect(a.status, path).toBe(307);
      const to = new URL(String(a.headers.location), baseURL);
      expect(to.origin, path).toBe(new URL(baseURL!).origin);
      expect(to.pathname + to.search, path).toBe(`/login?next=${next}`);
    }
    // next is compared after one decoding (P-20): the raw path, or the path decoded.
    for (const [path, ok] of [['/inbox/a%20b~c', ['/inbox/a%20b~c', '/inbox/a b~c']]] as const) {
      const a = await raw(baseURL!, 'GET', path, {});
      expect(a.status, path).toBe(307);
      const to = new URL(String(a.headers.location), baseURL);
      expect([...to.searchParams.keys()], path).toEqual(['next']);
      expect(ok, `${path}: next=${to.searchParams.get('next')}`).toContain(to.searchParams.get('next'));
    }
  });

  test('the open paths need no session', async ({ baseURL }) => {
    expect((await raw(baseURL!, 'GET', '/api/app-health', {})).status).toBe(200);
    const hook = await raw(baseURL!, 'POST', '/api/webhooks/isnap', { 'content-type': 'application/json', origin: FOREIGN }, '{}');
    expect([400, 204], 'the webhook receiver answers by its own rules, never 401 or 403').toContain(hook.status);
  });

  test('login: a wrong password is 401 wrong_password; the right one sets the session cookie', async ({ baseURL }) => {
    const wrong = await raw(baseURL!, 'POST', '/api/login', { 'content-type': 'application/json' }, JSON.stringify({ password: `${PASSWORD}-not` }));
    expect(wrong.status).toBe(401);
    expect(JSON.parse(wrong.body.toString('utf8')).error.code).toBe('wrong_password');
    expect(cookies(wrong)).toEqual([]);
    // A password that is not text is a wrong request, not a wrong password (P-8).
    const number = await raw(baseURL!, 'POST', '/api/login', { 'content-type': 'application/json' }, JSON.stringify({ password: 12345678 }));
    expect(number.status).toBe(400);
    expect(JSON.parse(number.body.toString('utf8')).error).toMatchObject({ code: 'validation_failed', issues: [{ path: 'password', code: 'invalid' }] });

    const { answer, cookie } = await signIn(baseURL!);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body.toString('utf8'))).toEqual({ ok: true });
    const set = cookies(answer);
    expect(set, 'one cookie: inbox_session').toHaveLength(1);
    const [pair, ...attrs] = set[0]!.split(';').map((s) => s.trim());
    expect(pair).toMatch(/^inbox_session=\d+\.[A-Za-z0-9_-]+$/);
    const expires = Number(pair!.split('=')[1]!.split('.')[0]);
    expect(Math.abs(expires - (Date.now() + 43_200_000)), 'expires in 12 h').toBeLessThan(120_000);
    const flags = new Map(attrs.map((a) => [a.split('=')[0]!.toLowerCase(), a.includes('=') ? a.slice(a.indexOf('=') + 1) : '']));
    expect(flags.get('path')).toBe('/');
    expect(flags.get('max-age')).toBe('43200');
    expect(flags.has('httponly')).toBe(true);
    expect(flags.get('samesite')?.toLowerCase()).toBe('lax');
    expect(flags.has('expires')).toBe(true);
    // Secure in production only (INBOX_ENV=production): the runner starts this suite's server so.
    if (process.env.CONFORMANCE_SECURE === '1') expect(flags.has('secure'), 'Secure in production').toBe(true);

    const app = await raw(baseURL!, 'GET', '/api/app', { cookie });
    expect(app.status).toBe(200);
    expect(cookies(app), 'no other cookie').toEqual([]);
    const page = await raw(baseURL!, 'GET', '/inbox', { cookie });
    expect(page.status).toBe(200);
    expect(cookies(page).filter((c) => !c.startsWith('inbox_session=')), 'no other cookie').toEqual([]);
  });

  test('a session that is tampered with, expired or malformed is refused', async ({ baseURL }) => {
    const { cookie } = await signIn(baseURL!);
    const [expires, signature] = cookie.slice('inbox_session='.length).split('.');
    // Change the first character: the last one also carries 2 padding bits, so a change there may decode to the same bytes.
    const flip = (signature!.startsWith('A') ? 'Q' : 'A') + signature!.slice(1);
    for (const bad of [`${expires}.${flip}`, `${Number(expires) + 1}.${signature}`, `${Date.now() - 1000}.${signature}`, `.${signature}`, `${expires}.`, `${expires}`, 'x.y', `${'9'.repeat(5_000)}.${signature}`]) {
      const a = await raw(baseURL!, 'GET', '/api/app', { cookie: `inbox_session=${bad}` });
      expect(a.status, bad.slice(0, 80)).toBe(401);
    }
  });

  test('logout deletes the cookie', async ({ baseURL }) => {
    const { cookie } = await signIn(baseURL!);
    const out = await raw(baseURL!, 'POST', '/api/logout', { cookie, 'content-type': 'application/json' });
    expect(out.status).toBe(200);
    const set = cookies(out).find((c) => c.startsWith('inbox_session='));
    expect(set, 'logout sets inbox_session').toBeDefined();
    expect(set!.split(';')[0]).toBe('inbox_session=');
    expect(set!.toLowerCase()).toMatch(/expires=thu, 01 jan 1970 00:00:00 gmt|max-age=0/);
  });

  test('a foreign Origin gets 403 bad_origin, before the session check', async ({ baseURL }) => {
    const { cookie } = await signIn(baseURL!);
    const cases: Record<string, string>[] = [{ cookie, origin: FOREIGN }, { origin: FOREIGN }, { cookie, 'sec-fetch-site': 'cross-site' }];
    for (const headers of cases) {
      const a = await raw(baseURL!, 'POST', '/api/messages', { 'content-type': 'application/json', ...headers }, '{}');
      expect(a.status, JSON.stringify(headers)).toBe(403);
      expect(JSON.parse(a.body.toString('utf8')).error.code).toBe('bad_origin');
      expect(cacheProblem(a.headers['cache-control'] as string | undefined, 'no-store'), JSON.stringify(headers)).toBeNull();
    }
    const login = await raw(baseURL!, 'POST', '/api/login', { 'content-type': 'application/json', origin: FOREIGN }, JSON.stringify({ password: PASSWORD }));
    expect(login.status, 'the login route is checked too').toBe(403);
  });

  test('the origin check covers every path, and no spelling of one gets past it', async ({ baseURL }) => {
    const { cookie } = await signIn(baseURL!);
    const before = await calls(baseURL!, cookie);
    const lookup = JSON.stringify({ handle: '+12025550142' });
    const json = { cookie, origin: FOREIGN, 'content-type': 'application/json' };
    for (const path of ['/inbox', '/nothing-here', '/assets/nothing.js', '/api/app-health']) {
      const a = await raw(baseURL!, 'POST', path, json, lookup);
      expect(a.status, path).toBe(403);
    }
    for (const path of ['/%61pi/lookup', '/api/%6Cookup', '/api;x/lookup', '/api/lookup/', '//api/lookup', '/%61pi/settings/webhooks']) {
      const a = await raw(baseURL!, 'POST', path, json, lookup);
      expect([307, 308, 400, 403, 404, 405], `${path} answered ${a.status}`).toContain(a.status); // a redirect to the right spelling meets the check there
    }
    expect(await calls(baseURL!, cookie), 'nothing was looked up').toEqual(before);
  });

  test('without a session no file is taken, however its path is spelled', async ({ baseURL }) => {
    const { cookie } = await signIn(baseURL!);
    const before = await calls(baseURL!, cookie);
    const form = multipart([{ name: 'file', filename: 'note.txt', content_type: 'text/plain', bytes: Buffer.from('note') }]);
    const a = await raw(baseURL!, 'POST', '/api/attachments', { 'content-type': form.type }, form.body);
    expect(a.status).toBe(401);
    expect(JSON.parse(a.body.toString('utf8')).error.code).toBe('not_signed_in');
    const foreign = await raw(baseURL!, 'POST', '/api/attachments', { cookie, origin: FOREIGN, 'content-type': form.type }, form.body);
    expect(foreign.status).toBe(403);
    for (const path of ['/api/attachments/', '/%61pi/attachments', '/api/attachment%73']) {
      const odd = await raw(baseURL!, 'POST', path, { 'content-type': form.type }, form.body);
      expect(odd.status, path).toBeGreaterThanOrEqual(300);
    }
    expect(await calls(baseURL!, cookie), 'no file was taken').toEqual(before);
  });

  test('signing in reads a body of 4,000,000 bytes and no more, also one that states no length', async ({ baseURL }) => {
    const right = JSON.stringify({ password: PASSWORD });
    for (const chunked of [false, true]) {
      const where = chunked ? 'no length stated' : 'length stated';
      const fits = await raw(baseURL!, 'POST', '/api/login', { 'content-type': 'application/json' }, padded(right, 4_000_000), { chunked });
      expect(fits.status, `the limit itself, ${where}`).toBe(200);
      const over = await raw(baseURL!, 'POST', '/api/login', { 'content-type': 'application/json' }, padded(right, 4_000_001), { chunked });
      expect([400, 413], `one byte more, ${where}: ${over.status}`).toContain(over.status);
      if (over.status === 400) expect(JSON.parse(over.body.toString('utf8')).error.code).toBe('invalid_json');
      expect(cookies(over), 'no session').toEqual([]);
    }
    // Where the body is optional, one that is too large is an error too, never {}: that would answer with every chat.
    const { cookie } = await signIn(baseURL!);
    const search = await raw(baseURL!, 'POST', '/api/chats', { cookie, 'content-type': 'application/json' }, padded(JSON.stringify({ search: 'x' }), 4_000_001));
    expect([400, 413], `POST /api/chats: ${search.status}`).toContain(search.status);
  });

  test('/login loads its script and styles with no session, and signing in opens the inbox', async ({ baseURL, page }) => {
    const login = await raw(baseURL!, 'GET', '/login', {});
    expect(login.status).toBe(200);
    const html = login.body.toString('utf8');
    const files = [...html.matchAll(/<(?:script[^>]*\ssrc|link[^>]*\shref)="(\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]!);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect((await raw(baseURL!, 'GET', f, {})).status, f).toBe(200);

    await page.goto('/inbox');
    await expect(page).toHaveURL(/\/login\?next=%2Finbox$/);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(page.getByRole('list', { name: 'Conversation list' })).toBeVisible();
  });

  test('signing in leads to a page of this inbox only', async ({ page }) => {
    test.setTimeout(120_000);
    const left: string[] = [];
    // Nothing may leave for the other host; if a page tries, the request stays here.
    await page.route((url) => url.hostname === 'elsewhere.example.com', (route) => (left.push(route.request().url()), route.abort()));
    await signInOn(page, '/login?next=%2Fsettings');
    await expect(page).toHaveURL(/\/settings$/);
    for (const next of ['%2F%2Felsewhere.example.com', '%2F%5Celsewhere.example.com', '%2F%09%2Felsewhere.example.com', '%2F%0A%2Felsewhere.example.com', 'https%3A%2F%2Felsewhere.example.com']) {
      await signInOn(page, `/login?next=${next}`);
      await expect(page, next).toHaveURL(/^http:\/\/[^/]+\/inbox$/);
    }
    expect(left).toEqual([]);
  });

  test('signing out leaves no message in the page: going back shows none, also with no network', async ({ page, context }) => {
    await signInOn(page, '/login');
    await expect(page).toHaveURL(/\/inbox$/);
    await page.getByRole('list', { name: 'Conversation list' }).getByRole('link').first().click();
    await expect(page.locator('[data-message-id]').first()).toBeVisible();
    await page.getByRole('link', { name: 'Settings' }).first().click();
    const out = page.getByRole('button', { name: /^Sign out/ });
    await expect(out).toBeVisible();
    await page.evaluate(() => Object.assign(window, { signedInPage: true }));
    await out.click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByLabel('Password')).toBeVisible();
    expect(await page.evaluate(() => 'signedInPage' in window), 'the page that held the messages is gone').toBe(false);
    await context.setOffline(true);
    await page.goBack({ timeout: 10_000 }).catch(() => null); // with no network the browser may have no page to show
    await page.waitForTimeout(500);
    await expect(page.locator('[data-message-id]')).toHaveCount(0);
    await context.setOffline(false);
    await page.goto('/inbox');
    await expect(page, 'the session is over').toHaveURL(/\/login\?next=%2Finbox$/);
  });

  test('signing out in one tab reaches the others', async ({ page, context }) => {
    await signInOn(page, '/login');
    await expect(page).toHaveURL(/\/inbox$/);
    const other = await context.newPage();
    await other.goto('/settings');
    await expect(page.getByRole('list', { name: 'Conversation list' })).toBeVisible();
    await other.getByRole('button', { name: /^Sign out/ }).click();
    await expect(other).toHaveURL(/\/login$/);
    await expect(page, 'the tab nobody touched').toHaveURL(/\/login$/);
    await expect(page.getByLabel('Password')).toBeVisible();
  });

  test('a sign-out that fails says so and keeps the drafts; one whose session was over already signs out', async ({ page, context }) => {
    await signInOn(page, '/login?next=%2Fsettings');
    const out = page.getByRole('button', { name: /^Sign out/ });
    await expect(out).toBeVisible();
    const draft = () => page.evaluate(() => localStorage.getItem('inbox:draft:chat_x'));
    await page.evaluate(() => localStorage.setItem('inbox:draft:chat_x', 'Not sent yet'));
    for (const answer of ['no answer', 'a 503'] as const) {
      await page.route('**/api/logout', (route) => (answer === 'a 503' ? route.fulfill({ status: 503, body: 'Service unavailable' }) : route.abort()));
      await out.click();
      await expect(page.getByText('Could not sign out. Try again.'), answer).toBeVisible();
      await expect(page).toHaveURL(/\/settings$/);
      expect(await draft(), `${answer}: the draft stays`).toBe('Not sent yet');
      await page.unroute('**/api/logout');
    }
    await context.clearCookies();
    await out.click();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel('Password')).toBeVisible();
    expect(await draft(), 'signed out: the draft is gone').toBeNull();
  });

  test('an inbox left open asks for the password once its session is over', async ({ page, context }) => {
    await signInOn(page, '/login');
    await expect(page.locator('[data-connection="live"]')).toBeVisible();
    await context.clearCookies();
    // The live channel drops, as after a sleep or a restart. Nobody clicks anything.
    await page.evaluate(() => (window as unknown as { __inboxDropLive: () => void }).__inboxDropLive());
    await expect(page).toHaveURL(/\/login\?next=%2Finbox$/, { timeout: 30_000 });
    await expect(page.getByLabel('Password')).toBeVisible();
  });

  test('a browser that keeps no session cookie is told so, not shown an empty form', async ({ page }) => {
    // What a Secure cookie comes to over plain http: the right password, and no cookie.
    await page.route('**/api/login', (route) => route.fulfill({ status: 200, json: { ok: true } }));
    await signInOn(page, '/login');
    await expect(page.getByText(/this browser kept no session/)).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
  });

  test('an id in the address is used as it stands: no link to the inbox signs anyone out', async ({ page }) => {
    await signInOn(page, '/login');
    await expect(page).toHaveURL(/\/inbox$/);
    const asked: string[] = [];
    page.on('request', (r) => void asked.push(new URL(r.url()).pathname));
    for (const path of ['/inbox/..%2Flogout%3F', '/inbox/..%5Clogout%3F', '/inbox/..%2F..%2Fapi%2Flogout%3F', '/lines/..%2Flogout%3F', '/lines/..%5Clogout%23']) {
      await page.goto(path); // a server may refuse an address with an encoded slash; that is fine too
      await page.waitForTimeout(1_000);
      expect(asked.filter((p) => p.startsWith('/api/logout')), path).toEqual([]);
      expect(await page.evaluate(() => fetch('/api/app').then((r) => r.status)), `${path}: still signed in`).toBe(200);
    }
  });
});
