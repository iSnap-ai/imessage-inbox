import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIE, sessionSecret, verifySession } from '@/lib/auth';

/**
 * Runs before every request (Next.js 16 "proxy", formerly middleware):
 *
 * 1. Live mode in production without APP_PASSWORD: refuse to serve.
 * 2. Mutating /api requests must come from this origin (CSRF): a request
 *    whose Origin names another host, or that a browser marks cross-site, is
 *    refused. The iSnap webhook receiver is exempt: its signature is its
 *    authentication.
 * 3. With APP_PASSWORD set, everything except /login, /api/login, the webhook
 *    receiver, /api/app-health and static assets needs a session.
 */
const OPEN_PATHS = new Set(['/api/webhooks/isnap', '/api/app-health']);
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

export async function proxy(req: NextRequest): Promise<NextResponse> {
  const { pathname } = req.nextUrl;
  if (OPEN_PATHS.has(pathname)) return NextResponse.next();

  const password = (process.env.APP_PASSWORD ?? '').trim();
  if (process.env.INBOX_MODE === 'live' && process.env.NODE_ENV === 'production' && !password) {
    return error(503, 'app_password_required');
  }

  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (mutating && pathname.startsWith('/api/') && !sameOrigin(req)) return error(403, 'bad_origin');

  if (!password || LOGIN_PATHS.has(pathname)) return NextResponse.next();
  const secret = await sessionSecret(password, process.env.APP_SESSION_SECRET);
  if (await verifySession(req.cookies.get(SESSION_COOKIE)?.value, secret)) return NextResponse.next();
  if (pathname.startsWith('/api/')) return error(401, 'not_signed_in');
  const login = new URL('/login', req.url);
  login.searchParams.set('next', pathname);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg).*)'],
};
