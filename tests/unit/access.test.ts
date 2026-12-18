import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';

/** P-13 to P-22: the checks before every route. */
const PASSWORD = 'conformance-pass';
const FOREIGN = { origin: 'https://elsewhere.example.com' };

afterEach(() => vi.unstubAllEnvs());

const ask = (method: string, path: string, headers: Record<string, string> = {}) => proxy(new NextRequest(new URL(path, 'http://localhost'), { method, headers: { host: 'localhost', ...headers } }));
const passed = (r: Response) => r.headers.get('x-middleware-next') === '1';
const code = async (r: Response) => `${r.status} ${((await r.json()) as { error: { code: string } }).error.code}`;

describe('the origin check (P-21)', () => {
  it('covers every path, whatever its spelling', async () => {
    for (const path of ['/api/lookup', '/%61pi/lookup', '/api;x/lookup', '/inbox', '/api/login', '/api/app-health', '/nothing']) {
      const answer = await ask('POST', path, FOREIGN);
      expect(await code(answer), path).toBe('403 bad_origin');
      expect(answer.headers.get('cache-control'), path).toBe('no-store');
      expect(passed(await ask('POST', path, { origin: 'http://localhost' })), path).toBe(true);
      expect(passed(await ask('GET', path, FOREIGN)), path).toBe(true);
    }
  });

  it('leaves out the webhook receiver only, by its exact path', async () => {
    expect(passed(await ask('POST', '/api/webhooks/isnap', FOREIGN))).toBe(true);
    for (const path of ['/api/webhooks/isnap/', '/api/webhooks/isnap/x', '/API/webhooks/isnap', '/api/webhooks/%69snap']) expect(await code(await ask('POST', path, FOREIGN)), path).toBe('403 bad_origin');
  });

  it('comes before the session check, on the health check too', async () => {
    vi.stubEnv('APP_PASSWORD', PASSWORD);
    expect(await code(await ask('POST', '/api/app-health', FOREIGN))).toBe('403 bad_origin');
    expect(passed(await ask('GET', '/api/app-health'))).toBe(true);
    expect(await code(await ask('POST', '/api/messages', FOREIGN))).toBe('403 bad_origin');
    expect((await ask('POST', '/%61pi/messages')).status).toBe(307); // to the sign-in page: no route runs without a session
  });
});

describe('live mode without APP_PASSWORD (P-22)', () => {
  it('answers 503 outside production too, all but the receiver and the health check', async () => {
    vi.stubEnv('INBOX_MODE', ' live ');
    for (const path of ['/api/app', '/inbox', '/login', '/api/login']) expect(await code(await ask('GET', path)), path).toBe('503 app_password_required');
    expect(await code(await ask('POST', '/api/messages', FOREIGN))).toBe('503 app_password_required');
    expect(passed(await ask('GET', '/api/app-health'))).toBe(true);
    expect(passed(await ask('POST', '/api/webhooks/isnap'))).toBe(true);
  });
});
