import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import * as attachments from '@/app/api/attachments/route';
import { createSession, sessionSecret } from '@/lib/auth';
import { getRuntime } from '@/lib/runtime';
import { config, proxy } from '@/proxy';

/** P-13 to P-22: the checks before every route, and the one route that runs them itself. */
const PASSWORD = 'conformance-pass';
const FOREIGN = { origin: 'https://elsewhere.example.com' };
const FORM = { 'content-type': 'multipart/form-data; boundary=x' };

afterEach(() => vi.unstubAllEnvs());

const ask = (method: string, path: string, headers: Record<string, string> = {}) => proxy(new NextRequest(new URL(path, 'http://localhost'), { method, headers: { host: 'localhost', ...headers } }));
const passed = (r: Response) => r.headers.get('x-middleware-next') === '1';
const code = async (r: Response) => `${r.status} ${((await r.json()) as { error: { code: string } }).error.code}`;
const session = async () => ({ cookie: `inbox_session=${await createSession(await sessionSecret(PASSWORD, undefined))}` });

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

describe('a file sent to /api/attachments', () => {
  /** A body that holds its bytes until `send()`: it says whether anyone asked for them, and when it has ended. */
  function watched(bytes = 'x') {
    const seen = { read: false, ended: false };
    let send!: () => void;
    const sent = new Promise<void>((resolve) => (send = resolve));
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(c) {
          seen.read = true;
          await sent;
          c.enqueue(new TextEncoder().encode(bytes));
          c.close();
          seen.ended = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { seen, body, send };
  }
  const post = (headers: Record<string, string>, body: BodyInit | null, method: keyof typeof attachments = 'POST') =>
    (attachments[method] as (r: Request) => Promise<Response>)(new Request('http://localhost/api/attachments', { method, headers: { host: 'localhost', ...headers }, body, duplex: 'half' } as RequestInit));

  it('is the only request that does not pass the proxy, by its exact path', () => {
    const matched = (url: string, headers: Record<string, string> = FORM) => unstable_doesMiddlewareMatch({ config, url, headers });
    expect(matched('/api/attachments')).toBe(false);
    expect(matched('/api/attachments?x=1')).toBe(false);
    for (const url of ['/api/attachments/', '/API/attachments', '/api/Attachments', '/%61pi/attachments', '/api/attachment%73', '/api/attachments/att_x', '/api/attachments.json', '/api/attachments.rsc', '/api/attachments%0A', '/api/attachmentsx', '//api/attachments', '/x/api/attachments']) {
      expect(matched(url), url).toBe(true);
    }
    for (const headers of [{}, { 'content-type': 'application/json' }, { 'content-type': 'text/plain; multipart/form-data' }]) expect(matched('/api/attachments', headers as Record<string, string>)).toBe(true);
    for (const url of ['/api/app', '/api/messages', '/inbox', '/login', '/']) expect(matched(url), url).toBe(true);
  });

  it('meets the same checks in the same order, before a byte of it is read; the answer ends once the body has', async () => {
    vi.stubEnv('APP_PASSWORD', PASSWORD);
    const refused = async (headers: Record<string, string>, expected: string) => {
      const { seen, body, send } = watched();
      const answer = await post({ ...FORM, ...headers }, body);
      // Decided while the body still holds every byte: the status is there, the answer not finished.
      expect([answer.status, answer.headers.get('cache-control'), seen.ended]).toEqual([Number(expected.slice(0, 3)), 'no-store', false]);
      const finished = code(answer);
      await new Promise((r) => setTimeout(r, 20));
      expect(seen.ended, 'nothing is dropped before the sender has sent it').toBe(false);
      send();
      expect(await finished).toBe(expected);
      expect(seen.ended, 'the rest of the body was read and dropped').toBe(true);
    };
    for (const [headers, expected] of [
      [{}, '401 not_signed_in'],
      [{ cookie: 'inbox_session=1.x' }, '401 not_signed_in'],
      [FOREIGN, '403 bad_origin'],
      [{ ...FOREIGN, ...(await session()) }, '403 bad_origin'],
      [{ 'sec-fetch-site': 'cross-site', ...(await session()) }, '403 bad_origin'],
    ] as [Record<string, string>, string][]) {
      await refused(headers, expected);
    }
    vi.stubEnv('APP_PASSWORD', '');
    vi.stubEnv('INBOX_MODE', 'live');
    await refused(FOREIGN, '503 app_password_required');
  });

  it('answers the other methods as before: 401 without a session, else 405, and 204 with Allow to OPTIONS', async () => {
    vi.stubEnv('APP_PASSWORD', PASSWORD);
    const signedIn = await session();
    for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const) {
      expect((await post({}, null, method)).status, method).toBe(401);
      const answer = await post(signedIn, null, method);
      expect([answer.status, await answer.text(), answer.headers.get('allow')], method).toEqual(method === 'OPTIONS' ? [204, '', 'OPTIONS, POST'] : [405, '', null]);
    }
    for (const method of ['PUT', 'PATCH', 'DELETE'] as const) expect(await code(await post({ ...signedIn, ...FOREIGN }, null, method)), method).toBe('403 bad_origin');
  });

  const form = (size: number) =>
    Buffer.concat([Buffer.from('--x\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n'), Buffer.alloc(size, 1), Buffer.from('\r\n--x--\r\n')]);

  it('holds the upload limit while the body is read', async () => {
    const env = getRuntime().env;
    const before = env.maxUploadBytes;
    env.maxUploadBytes = 1_500_000;
    try {
      expect((await post(FORM, new Uint8Array(form(1_500_000)))).status).toBe(201);
      expect(await code(await post(FORM, new Uint8Array(form(1_500_001))))).toBe('413 file_too_large');
      // A chunked body without an end: refused soon after the limit, not collected.
      let sent = 0;
      let ended = false;
      const endless = new ReadableStream<Uint8Array>({
        async pull(c) {
          if (sent > 8_000_000) return (ended = true), c.close();
          if (sent > 2_600_000) await new Promise((r) => setTimeout(r, 5));
          sent += 100_000;
          c.enqueue(sent === 100_000 ? new Uint8Array(form(100_000).subarray(0, 100_000)) : new Uint8Array(100_000));
        },
      });
      const answer = await post(FORM, endless);
      expect(answer.status).toBe(413);
      expect(sent).toBeLessThan(3_500_000);
      expect(ended).toBe(false);
      // The rest is read and dropped, and the answer ends with it, so the sender sees the answer.
      expect(await code(answer)).toBe('413 file_too_large');
      expect(ended).toBe(true);
      expect(await code(await post({ ...FORM, 'content-length': '2500001' }, new Uint8Array(form(10))))).toBe('413 file_too_large');
    } finally {
      env.maxUploadBytes = before;
    }
  });
});
