import { describe, expect, it } from 'vitest';
import { ConfigError, readEnv } from '@/lib/env';

const KEY = 'isnap_test_' + '0'.repeat(64);
const live = (extra: Record<string, string>) => readEnv({ INBOX_MODE: 'live', ISNAP_API_KEY: KEY, ...extra } as unknown as NodeJS.ProcessEnv);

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
    const env = readEnv({ APP_PASSWORD: '  secret  ', APP_SESSION_SECRET: '  a session secret of 32 characters  ' } as unknown as NodeJS.ProcessEnv);
    expect(env.appPassword).toBe('secret');
    expect(env.sessionSecret).toBe('  a session secret of 32 characters  ');
  });
});
