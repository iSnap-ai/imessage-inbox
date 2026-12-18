import { NextResponse, type NextRequest } from 'next/server';
import { refusal } from '@/lib/access';

/**
 * Runs before every request (Next.js 16 "proxy", formerly middleware): the
 * access checks of lib/access.ts.
 *
 * One request does not come here: a file sent to exactly /api/attachments.
 * Next.js keeps the first 10 MB of a body that passes the proxy and drops the
 * rest, so a larger file would never arrive. That route runs the same checks
 * itself before it reads a byte. Any other spelling of the path, and any
 * other request to it, still comes here.
 */
export async function proxy(req: NextRequest): Promise<NextResponse> {
  return (await refusal(req)) ?? NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|icon.svg|api/attachments$).*)',
    { source: '/api/attachments', missing: [{ type: 'header', key: 'content-type', value: 'multipart/form-data.*' }] },
  ],
};
