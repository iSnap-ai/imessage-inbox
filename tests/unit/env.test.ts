import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, readEnv } from '@/lib/env';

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

describe('a setting that is refused', () => {
  afterEach(() => {
    vi.doUnmock('@/lib/runtime');
    vi.restoreAllMocks();
  });

  it('ends the process with one clear line, where Next.js would keep answering 500', async () => {
    vi.resetModules();
    const env = await import('@/lib/env');
    vi.doMock('@/lib/runtime', async (original) => ({
      ...(await original<typeof import('@/lib/runtime')>()),
      getRuntime: () => env.readEnv({ INBOX_MODE: 'live', ISNAP_API_KEY: KEY } as unknown as NodeJS.ProcessEnv),
    }));
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    (await import('@/lib/sync/start')).start();
    expect(exit).toHaveBeenCalledWith(1);
    expect(said.mock.calls).toEqual([[expect.stringMatching(/^The inbox did not start\. INBOX_MODE=live needs APP_PASSWORD.*openssl rand -base64 24$/)]]);
  });
});
