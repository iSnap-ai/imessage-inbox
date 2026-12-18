import { getRuntime } from '@/lib/runtime';
import { react } from '@/lib/inbox';
import { AppError, handle, json, readJson, type Ctx } from '@/lib/http';
import { TAPBACKS, type ReactionRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Tapbacks (P-46). The 202 means requested: the reaction is confirmed by reaction.added. */
export const POST = handle(async (req: Request, { params }: Ctx<{ id: string }>) => {
  const { type } = await readJson<ReactionRequest>(req);
  if (!TAPBACKS.includes(type)) throw new AppError(400, 'validation_failed', [{ path: 'type', code: 'invalid' }]);
  return json(await react(getRuntime(), (await params).id, type), 202);
});

export const DELETE = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => json(await react(getRuntime(), (await params).id, null)));
