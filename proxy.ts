import { NextResponse, type NextRequest } from 'next/server';
import { refusal } from '@/lib/access';

/**
 * Runs before every request (Next.js 16 "proxy", formerly middleware): the
 * access checks of lib/access.ts.
 */
export async function proxy(req: NextRequest): Promise<NextResponse> {
  return (await refusal(req)) ?? NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg).*)'],
};
