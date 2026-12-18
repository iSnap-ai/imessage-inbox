/**
 * App access (spec §8): one shared password, and a session in an
 * HMAC-signed cookie (HttpOnly, Secure in production, SameSite=Lax, 12 h).
 * With no APP_PASSWORD the app is open: fine for demo mode and local
 * development. Live mode in production refuses to start without it.
 *
 * Uses Web Crypto so proxy.ts can verify sessions too.
 */
export const SESSION_COOKIE = 'inbox_session';
export const SESSION_TTL_MS = 12 * 3600_000;

const enc = new TextEncoder();

function b64url(bytes: ArrayBuffer): string {
  return Buffer.from(bytes).toString('base64url');
}

async function key(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/** APP_SESSION_SECRET, or one derived from the password (changing the password ends every session). */
export async function sessionSecret(password: string, configured: string | undefined): Promise<string> {
  if (configured && configured.length >= 32) return configured;
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`inbox-session:${password}`));
  return b64url(digest);
}

export async function createSession(secret: string, now = Date.now()): Promise<string> {
  const expires = String(now + SESSION_TTL_MS);
  const sig = await crypto.subtle.sign('HMAC', await key(secret), enc.encode(expires));
  return `${expires}.${b64url(sig)}`;
}

export async function verifySession(token: string | undefined, secret: string, now = Date.now()): Promise<boolean> {
  if (!token) return false;
  const [expires, sig, ...more] = token.split('.');
  if (!expires || !sig || more.length > 0 || !/^\d+$/.test(expires) || Number(expires) < now) return false;
  try {
    return await crypto.subtle.verify('HMAC', await key(secret), Buffer.from(sig, 'base64url'), enc.encode(expires));
  } catch {
    return false;
  }
}

/** Compares two passwords in constant time (by their SHA-256 digests). */
export async function samePassword(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const x = new Uint8Array(da);
  const y = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}
