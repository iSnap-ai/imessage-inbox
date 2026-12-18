import { readFileSync } from 'node:fs';
import type { APIRequestContext } from '@playwright/test';
import { expect, resetDemo, test } from '../lib/conformance.ts';
import { raw, type RawAnswer } from '../lib/contract.ts';
import { cacheProblem, mediaTypeProblem } from '../lib/headers.ts';
import { LiveReader } from '../lib/sse.ts';

/**
 * Site headers, file-download headers and the UI paths (kit/PORTING.md P-23
 * to P-26), as every version other than the reference serves them: kit/ui
 * straight from disk, with `script-src 'self'`. The reference itself is
 * checked through scripts/serve-spa.mjs.
 */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const INDEX = readFileSync(new URL('../../ui/index.html', import.meta.url));
const PAGES = ['/inbox', '/inbox/chat_Unknown000000000000000001', '/inbox/a/b', '/new', '/lines/line_Unknown000000000000000001', '/login', '/settings', '/settings/webhooks'];
// Paths are case-sensitive (P-25): /Inbox is not a page.
const NOT_FOUND = ['/index.html', '/nothing-here', '/inbox.html', '/lines', '/lines/a/b', '/new/x', '/settings/other', '/favicon.ico', '/assets/missing.js', '/ui/index.html', '/Inbox', '/SETTINGS', '/API/app'];
const TRAILING = ['/inbox/', '/new/', '/settings/', '/settings/webhooks/', '/login/', '/lines/line_Unknown000000000000000001/'];

const header = (a: RawAnswer, name: string) => {
  const v = a.headers[name];
  return Array.isArray(v) ? v.join(', ') : v;
};

function siteHeaders(a: RawAnswer, where: string) {
  expect(header(a, 'content-security-policy'), `${where}: Content-Security-Policy`).toBe(CSP);
  expect(header(a, 'referrer-policy'), `${where}: Referrer-Policy`).toBe('no-referrer');
  expect(header(a, 'x-content-type-options'), `${where}: X-Content-Type-Options`).toBe('nosniff');
  expect(header(a, 'x-frame-options'), `${where}: X-Frame-Options`).toBe('DENY');
}

const get = (baseURL: string, path: string) => raw(baseURL, 'GET', path, {});

async function files(request: APIRequestContext) {
  const chats = (await (await request.get('/api/chats')).json()).items as { id: string }[];
  const out: { id: string; filename: string; content_type: string }[] = [];
  for (const c of chats) {
    const thread = (await (await request.get(`/api/chats/${c.id}/messages`)).json()).items as { attachments: { id: string; filename: string; content_type: string }[] }[];
    out.push(...thread.flatMap((m) => m.attachments));
  }
  return out;
}

test.describe('headers', () => {
  test('the page paths serve kit/ui/index.html unchanged, with no-cache and the site headers', async ({ baseURL }) => {
    for (const path of PAGES) {
      const a = await get(baseURL!, path);
      expect(a.status, path).toBe(200);
      expect(String(header(a, 'content-type')).toLowerCase(), path).toMatch(/^text\/html(;|$)/);
      expect(cacheProblem(header(a, 'cache-control'), 'no-cache'), path).toBeNull();
      expect(a.body.equals(INDEX), `${path}: the body is kit/ui/index.html`).toBe(true);
      siteHeaders(a, path);
    }
  });

  test('a page path with a trailing slash answers 404, a redirect to the path without it, or the page', async ({ baseURL }) => {
    for (const path of TRAILING) {
      const a = await get(baseURL!, path);
      const bare = path.slice(0, -1);
      if (a.status === 307 || a.status === 308) expect(new URL(String(header(a, 'location')), baseURL).pathname, path).toBe(bare);
      else if (a.status === 200) expect(a.body.equals(INDEX), `${path}: the body is kit/ui/index.html`).toBe(true);
      else expect(a.status, path).toBe(404);
    }
  });

  test('/ answers 307 to /inbox', async ({ baseURL }) => {
    const a = await get(baseURL!, '/');
    expect(a.status).toBe(307);
    const to = new URL(String(header(a, 'location')), baseURL);
    expect(to.origin + to.pathname + to.search).toBe(new URL('/inbox', baseURL).href);
  });

  test('/index.html and every other path answer 404, with the site headers', async ({ baseURL }) => {
    for (const path of NOT_FOUND) {
      const a = await get(baseURL!, path);
      expect(a.status, path).toBe(404);
      siteHeaders(a, path);
    }
  });

  test('/assets/* answers 200 with an immutable cache, nosniff and the site headers', async ({ baseURL }) => {
    const html = INDEX.toString('utf8');
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]!);
    expect(assets.length, 'index.html loads its script and styles from /assets/').toBeGreaterThanOrEqual(2);
    expect(html, 'no inline script').not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
    for (const path of assets) {
      const a = await get(baseURL!, path);
      expect(a.status, path).toBe(200);
      expect(cacheProblem(header(a, 'cache-control'), 'public, max-age=31536000, immutable'), path).toBeNull();
      const type = String(header(a, 'content-type')).toLowerCase();
      if (path.endsWith('.js')) expect(type, path).toMatch(/^(text|application)\/javascript(;|$)/);
      if (path.endsWith('.css')) expect(type, path).toMatch(/^text\/css(;|$)/);
      expect(a.body.equals(readFileSync(new URL(`../../ui${path}`, import.meta.url))), `${path}: the bytes of kit/ui`).toBe(true);
      siteHeaders(a, path);
    }
  });

  test('JSON answers and the live channel carry the site headers', async ({ baseURL }) => {
    for (const path of ['/api/app', '/api/chats', '/api/nothing-here']) siteHeaders(await get(baseURL!, path), path);
    const live = await new LiveReader().open(baseURL!);
    try {
      siteHeaders({ status: live.status, headers: live.headers, body: Buffer.alloc(0) }, '/api/live');
    } finally {
      live.close();
    }
  });

  test('an unknown /api path answers the JSON envelope with 404 not_found', async ({ baseURL }) => {
    for (const method of ['GET', 'POST', 'DELETE']) {
      const a = await raw(baseURL!, method, '/api/nothing/here', { 'content-type': 'application/json' }, method === 'GET' ? undefined : '{}');
      expect(a.status, method).toBe(404);
      expect(mediaTypeProblem(header(a, 'content-type'), 'application/json'), method).toBeNull();
      expect(cacheProblem(header(a, 'cache-control'), 'no-store'), method).toBeNull();
      expect(JSON.parse(a.body.toString('utf8')).error, method).toMatchObject({ status: 404, code: 'not_found', kind: 'app' });
    }
  });

  test('file downloads: sandbox, no-store, inline only for safe types, an RFC 5987 name, no site CSP', async ({ baseURL, request }) => {
    await resetDemo(request);
    const list = await files(request);
    expect(list.length, 'the demo has files').toBeGreaterThan(0);
    const safe = /^(image\/(jpeg|png|gif|webp)|video\/mp4|audio\/.+)$/;
    const enc = (s: string) => encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    let served = 0;
    for (const f of list) {
      const a = await get(baseURL!, `/api/files/${f.id}`);
      if (a.status === 410) continue; // expired on purpose in the demo
      expect(a.status, f.filename).toBe(200);
      served += 1;
      expect(mediaTypeProblem(header(a, 'content-type'), f.content_type), f.filename).toBeNull();
      expect(cacheProblem(header(a, 'cache-control'), 'private, no-store'), f.filename).toBeNull();
      expect(header(a, 'x-content-type-options'), f.filename).toBe('nosniff');
      expect(header(a, 'content-security-policy'), f.filename).toBe('sandbox');
      expect(header(a, 'content-disposition'), f.filename).toBe(`${safe.test(f.content_type) ? 'inline' : 'attachment'}; filename*=UTF-8''${enc(f.filename)}`);
      if (header(a, 'content-length') !== undefined) expect(Number(header(a, 'content-length')), f.filename).toBe(a.body.length);
      // A framework that adds the site headers everywhere may leave these two (P-24); the CSP must be sandbox alone.
      expect([undefined, 'DENY'], `${f.filename}: X-Frame-Options`).toContain(header(a, 'x-frame-options'));
      expect([undefined, 'no-referrer'], `${f.filename}: Referrer-Policy`).toContain(header(a, 'referrer-policy'));
    }
    expect(served, 'at least one file is served').toBeGreaterThan(0);
  });
});
