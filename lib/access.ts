import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIE, sessionSecret, verifySession } from '@/lib/auth';

/**
 * The access checks of kit/PORTING.md (P-13), in order. They run before every
 * route: proxy.ts calls them for each request, and the upload route calls
 * them itself, because its body must not pass through the proxy.
 *
 * 1. The iSnap webhook receiver skips every check: its signature is its
 *    authentication.
 * 2. Live mode without APP_PASSWORD answers 503 (P-22). It refuses to start
 *    like that; this is the second lock.
 * 3. A request that is not GET, HEAD or OPTIONS must come from this origin,
 *    whatever its path (P-21): one whose Origin names another host, or that a
 *    browser marks cross-site, is refused.
 * 4. The health check, the sign-in page and its route need no session.
 * 5. With APP_PASSWORD set, everything else does (P-20).
 *
 * Paths are compared exactly, as the request gives them.
 */
const WEBHOOK_PATH = '/api/webhooks/isnap';
const HEALTH_PATH = '/api/app-health';
const LOGIN_PATHS = new Set(['/login', '/api/login']);

function error(status: number, code: string): NextResponse {
  return NextResponse.json({ error: { status, code, kind: 'app', trace_id: null, request_id: null, retry_after: null, issues: [] } }, { status, headers: { 'Cache-Control': 'no-store' } });
}

function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  if (origin) {
    try {
      return new URL(origin).host === (req.headers.get('x-forwarded-host') ?? req.headers.get('host'));
    } catch {
      return false;
    }
  }
  return req.headers.get('sec-fetch-site') !== 'cross-site';
}

/** The answer that refuses the request, or null when it may go on. Reads the method, the path and the headers, never the body. */
export async function refusal(req: NextRequest): Promise<NextResponse | null> {
  const { pathname } = req.nextUrl;
  if (pathname === WEBHOOK_PATH) return null;

  const password = (process.env.APP_PASSWORD ?? '').trim();
  if ((process.env.INBOX_MODE ?? '').trim() === 'live' && !password && pathname !== HEALTH_PATH) return error(503, 'app_password_required');

  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !sameOrigin(req)) return error(403, 'bad_origin');

  if (!password || pathname === HEALTH_PATH || LOGIN_PATHS.has(pathname)) return null;
  const secret = await sessionSecret(password, process.env.APP_SESSION_SECRET);
  if (await verifySession(req.cookies.get(SESSION_COOKIE)?.value, secret)) return null;
  if (pathname.startsWith('/api/')) return error(401, 'not_signed_in');
  const login = new URL('/login', req.url);
  login.searchParams.set('next', pathname);
  return NextResponse.redirect(login);
}
