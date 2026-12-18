import { getRuntime } from '@/lib/runtime';
import { cancelMessage, refreshMessage } from '@/lib/inbox';
import { AppError, handle, json, type Ctx } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Re-read one message from iSnap (outside the 60-per-minute message budget). */
export const GET = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => {
  const m = await refreshMessage(getRuntime(), (await params).id);
  if (!m) throw new AppError(404, 'not_found');
  return json(m);
});

/** Cancel a queued or held message (P-46). */
export const DELETE = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => json(await cancelMessage(getRuntime(), (await params).id)));
