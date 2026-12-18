import { cookies } from 'next/headers';
import { SESSION_COOKIE, SESSION_TTL_MS, createSession, samePassword, sessionSecret } from '@/lib/auth';
import { AppError, checkFields, handle, json, readJson } from '@/lib/http';
import type { LoginRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = handle(async (req: Request) => {
  const password = (process.env.APP_PASSWORD ?? '').trim();
  if (!password) return json({ ok: true });
  const body = await readJson<Partial<LoginRequest>>(req);
  checkFields(body, { password: 'string' });
  if (!(await samePassword(body.password ?? '', password))) throw new AppError(401, 'wrong_password');
  const token = await createSession(await sessionSecret(password, process.env.APP_SESSION_SECRET));
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_MS / 1000,
  });
  return json({ ok: true });
});
