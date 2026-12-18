import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, readEnv } from '@/lib/env';
import { openDatabase } from '@/lib/store/db';

const KEY = 'isnap_test_' + '0'.repeat(64);
const read = (env: Record<string, string>) => readEnv(env as unknown as NodeJS.ProcessEnv);
const live = (extra: Record<string, string>) => read({ INBOX_MODE: 'live', ISNAP_API_KEY: KEY, APP_PASSWORD: 'conformance-pass', ...extra });

describe('ISNAP_BASE_URL', () => {
  it('is the official API when unset or empty', () => {
    expect(live({}).baseUrl).toBeUndefined();
    expect(live({ ISNAP_BASE_URL: '  ' }).baseUrl).toBeUndefined();
  });

  it('accepts https on any host', () => {
    expect(live({ ISNAP_BASE_URL: 'https://isnap-proxy.example.com' }).baseUrl).toBe('https://isnap-proxy.example.com');
  });

  it('accepts http only for 127.0.0.1, localhost and [::1]', () => {
    for (const url of ['http://127.0.0.1:4010', 'http://localhost:9', 'http://[::1]:4010']) expect(live({ ISNAP_BASE_URL: url }).baseUrl).toBe(url);
    for (const url of ['http://example.com', 'http://10.0.0.5:4010', 'http://127.0.0.2', 'http://localhost.example.com']) {
      expect(() => live({ ISNAP_BASE_URL: url })).toThrow(ConfigError);
    }
  });

  it('refuses other schemes and text that is not a URL', () => {
    for (const url of ['ftp://localhost', 'api.isnap.ai', 'not a url']) expect(() => live({ ISNAP_BASE_URL: url })).toThrow(ConfigError);
  });
});

describe('APP_PASSWORD and APP_SESSION_SECRET', () => {
  it('trims the password and reads the session secret as given (P-14)', () => {
    const env = read({ APP_PASSWORD: '  secret  ', APP_SESSION_SECRET: '  a session secret of 32 characters  ' });
    expect(env.appPassword).toBe('secret');
    expect(env.sessionSecret).toBe('  a session secret of 32 characters  ');
  });

  it('live mode does not start without a password of 16 characters, in production or not (P-59)', () => {
    for (const NODE_ENV of ['development', 'production', 'test']) {
      for (const APP_PASSWORD of ['', '   ', 'fifteen-letters', ` ${'x'.repeat(15)} `, '\u{1F511}'.repeat(7) + 'x']) {
        expect(() => live({ NODE_ENV, APP_PASSWORD }), `${NODE_ENV} ${APP_PASSWORD}`).toThrow(ConfigError);
        expect(() => live({ NODE_ENV, APP_PASSWORD })).toThrow('openssl rand -base64 24');
      }
      // Counted in UTF-16 code units: an emoji is two.
      for (const APP_PASSWORD of ['conformance-pass', ` ${'x'.repeat(16)} `, '\u{1F511}'.repeat(8)]) expect(live({ NODE_ENV, APP_PASSWORD }).appPassword).toBe(APP_PASSWORD.trim());
    }
  });

  it('demo mode takes any password, or none', () => {
    expect(read({ APP_PASSWORD: 'short' }).appPassword).toBe('short');
    expect(read({}).appPassword).toBe('');
  });

  it('a session secret that is set has 32 characters, in both modes (P-15)', () => {
    for (const APP_SESSION_SECRET of ['x', ' ', 'x'.repeat(31), ' '.repeat(31)]) {
      expect(() => read({ APP_SESSION_SECRET })).toThrow(ConfigError);
      expect(() => live({ APP_SESSION_SECRET })).toThrow('APP_SESSION_SECRET');
    }
    expect(read({ APP_SESSION_SECRET: '' }).sessionSecret).toBe('');
    expect(live({ APP_SESSION_SECRET: 'x'.repeat(32) }).sessionSecret).toBe('x'.repeat(32));
  });

  it('the message names the setting, never its value', () => {
    for (const env of [{ APP_PASSWORD: 'my-own-words' }, { APP_SESSION_SECRET: 'my-own-words' }] as Record<string, string>[]) {
      let said = '';
      try {
        live(env);
      } catch (err) {
        said = (err as Error).message;
      }
      expect(said).not.toBe('');
      expect(said).not.toContain('my-own-words');
    }
  });
});

describe('a start that fails', () => {
  afterEach(() => {
    vi.doUnmock('@/lib/runtime');
    vi.restoreAllMocks();
  });

  /** Starts with a runtime that cannot be made; the lines it prints and the code it ends with. */
  async function startWith(getRuntime: () => unknown) {
    vi.restoreAllMocks();
    vi.resetModules();
    vi.doMock('@/lib/runtime', async (original) => ({ ...(await original<typeof import('@/lib/runtime')>()), getRuntime }));
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    (await import('@/lib/sync/start')).start();
    return { lines: said.mock.calls.map((c) => c.join(' ')), codes: exit.mock.calls.map((c) => c[0]) };
  }

  it('a refused setting ends the process with one line, where Next.js would keep answering 500', async () => {
    const { lines, codes } = await startWith(() => live({ APP_PASSWORD: '' }));
    expect(codes).toEqual([1]);
    expect(lines).toEqual([expect.stringMatching(/^The inbox did not start\. INBOX_MODE=live needs APP_PASSWORD.*openssl rand -base64 24$/)]);
  });

  it('so does a data folder that cannot be made, or a database that cannot be opened', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'inbox-start-'));
    try {
      writeFileSync(path.join(dir, 'file'), '');
      mkdirSync(path.join(dir, 'inbox.sqlite'));
      for (const dataDir of [path.join(dir, 'file', 'data'), dir]) {
        const { lines, codes } = await startWith(() => openDatabase(dataDir));
        expect(codes, dataDir).toEqual([1]);
        expect(lines, dataDir).toEqual([expect.stringMatching(/^The inbox did not start\. \S.*$/)]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('.env.example', () => {
  /** As `docker run --env-file` reads it: everything after the = is the value. */
  const file = Object.fromEntries(
    readFileSync('.env.example', 'utf8')
      .split('\n')
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );

  it('passed to the Docker image as it stands, overrides no default of the image or the app', () => {
    const image = Object.fromEntries([...readFileSync('Dockerfile', 'utf8').matchAll(/^ENV (.+)$/gm)].flatMap((m) => m[1]!.split(' ')).map((kv) => kv.split('=') as [string, string]));
    expect(image.INBOX_DATA_DIR).toBe('/data');
    for (const name of Object.keys(image)) expect(file[name] ?? image[name], name).toBe(image[name]);
    expect(read({ ...image, ...file })).toEqual({ ...read(image), baseUrl: 'https://api.isnap.ai' }); // the SDK's own default, written out
    const set = { INBOX_MODE: 'live', ISNAP_API_KEY: KEY, APP_PASSWORD: 'conformance-pass' };
    expect(read({ ...image, ...file, ...set })).toEqual({ ...read({ ...image, ...set }), baseUrl: 'https://api.isnap.ai' });
  });

  it('keeps comments off the lines with a value', () => {
    for (const [name, value] of Object.entries(file)) expect(value, name).not.toMatch(/[#\s]/);
  });
});
