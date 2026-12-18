import 'server-only';

/**
 * Configuration, read once and validated at start (P-59). The process
 * refuses to start on a configuration that would be unsafe:
 * - live mode without ISNAP_API_KEY;
 * - webhook events without a signing secret (never defaulted, never '');
 * - live mode without APP_PASSWORD, or with one under 16 characters: the
 *   network this server runs in can reach it, also on a computer at home;
 * - an APP_SESSION_SECRET that is set but too short to sign sessions.
 */
export interface Env {
  mode: 'demo' | 'live';
  apiKey: string;
  baseUrl: string | undefined;
  lineIds: string[];
  events: 'stream' | 'webhook';
  webhookSecrets: string[];
  feedPollSeconds: number;
  appPassword: string;
  sessionSecret: string;
  dataDir: string | null; // null = in memory
  retentionDays: number;
  readReceipts: 'open' | 'manual';
  archiveAttachments: boolean;
  maxUploadBytes: number;
  chatSyncMax: number;
  production: boolean;
  demo: { seed: number; speed: number; autoplay: boolean; failRate: number };
}

export class ConfigError extends Error {}

/** Lengths count UTF-16 code units, as everywhere in kit/PORTING.md. */
export const MIN_PASSWORD = 16;
export const MIN_SESSION_SECRET = 32;

function int(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new ConfigError(`${name} must be a non-negative number.`);
  return n;
}

const MAKE_PASSWORD = 'To make one: openssl rand -base64 24';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** ISNAP_BASE_URL: https, or http only for a loopback host (a local fake or proxy). Unset means the official API. */
function baseUrl(value: string | undefined): string | undefined {
  const raw = (value ?? '').trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError('ISNAP_BASE_URL must be a URL.');
  }
  if (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))) return raw;
  throw new ConfigError('ISNAP_BASE_URL must use https://, or http:// only for 127.0.0.1, localhost or [::1].');
}

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function readEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const mode = (source.INBOX_MODE ?? 'demo').trim() === 'live' ? 'live' : 'demo';
  const apiKey = (source.ISNAP_API_KEY ?? '').trim();
  const webhookSecrets = list(source.ISNAP_WEBHOOK_SECRET);
  const eventsSetting = (source.ISNAP_EVENTS ?? 'auto').trim();
  const production = source.NODE_ENV === 'production';
  const appPassword = (source.APP_PASSWORD ?? '').trim();
  const sessionSecret = source.APP_SESSION_SECRET ?? ''; // as given (P-14): spaces are part of the key

  if (!['auto', 'stream', 'webhook'].includes(eventsSetting)) {
    throw new ConfigError('ISNAP_EVENTS must be auto, stream or webhook.');
  }
  const events: Env['events'] =
    eventsSetting === 'auto' ? (webhookSecrets.length > 0 ? 'webhook' : 'stream') : (eventsSetting as Env['events']);

  if (mode === 'live') {
    if (!apiKey) throw new ConfigError('INBOX_MODE=live needs ISNAP_API_KEY.');
    if (events === 'webhook' && webhookSecrets.length === 0) {
      throw new ConfigError('ISNAP_EVENTS=webhook needs ISNAP_WEBHOOK_SECRET. Run npm run webhook:create.');
    }
    if (!appPassword) {
      throw new ConfigError(`INBOX_MODE=live needs APP_PASSWORD: without it, anyone who can reach this server reads and sends your messages. ${MAKE_PASSWORD}`);
    }
    if (appPassword.length < MIN_PASSWORD) {
      throw new ConfigError(`APP_PASSWORD must have at least ${MIN_PASSWORD} characters in live mode. ${MAKE_PASSWORD}`);
    }
  }
  if (sessionSecret && sessionSecret.length < MIN_SESSION_SECRET) {
    throw new ConfigError(`APP_SESSION_SECRET must have at least ${MIN_SESSION_SECRET} characters, or be left empty. To make one: openssl rand -base64 32`);
  }

  const dataDirSetting = (source.INBOX_DATA_DIR ?? '').trim();
  const dataDir = dataDirSetting || (mode === 'live' ? './data' : null);

  return {
    mode,
    apiKey,
    baseUrl: baseUrl(source.ISNAP_BASE_URL),
    lineIds: list(source.ISNAP_LINE_IDS),
    events,
    webhookSecrets,
    feedPollSeconds: int(source.ISNAP_FEED_POLL_SECONDS, 300, 'ISNAP_FEED_POLL_SECONDS'),
    appPassword,
    sessionSecret,
    dataDir,
    retentionDays: int(source.INBOX_RETENTION_DAYS, 30, 'INBOX_RETENTION_DAYS'),
    readReceipts: source.INBOX_READ_RECEIPTS === 'manual' ? 'manual' : 'open',
    archiveAttachments: source.INBOX_ARCHIVE_ATTACHMENTS === 'true',
    maxUploadBytes: int(source.INBOX_MAX_UPLOAD_BYTES, 100_000_000, 'INBOX_MAX_UPLOAD_BYTES'),
    chatSyncMax: int(source.CHAT_SYNC_MAX, 500, 'CHAT_SYNC_MAX'),
    production,
    demo: {
      seed: int(source.DEMO_SEED, 1, 'DEMO_SEED'),
      speed: Math.max(0.1, int(source.DEMO_SPEED, 1, 'DEMO_SPEED')),
      autoplay: source.DEMO_AUTOPLAY !== 'false',
      failRate: Math.min(1, int(source.DEMO_FAIL_RATE, 0.1, 'DEMO_FAIL_RATE')),
    },
  };
}

const globalEnv = globalThis as unknown as { __inboxEnv?: Env };

export function getEnv(): Env {
  globalEnv.__inboxEnv ??= readEnv();
  return globalEnv.__inboxEnv;
}

/** Key kind from its format (docs: authentication). */
export function keyKind(key: string): 'api_live' | 'api_test' | 'trial' | 'unknown' {
  if (/^isnap_live_[0-9a-f]{64}$/.test(key)) return 'api_live';
  if (/^isnap_test_[0-9a-f]{64}$/.test(key)) return 'api_test';
  if (/^isnap_test_[A-Za-z0-9_-]{43}$/.test(key)) return 'trial';
  return 'unknown';
}
