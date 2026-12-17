import { getRuntime } from '@/lib/runtime';
import { AppError, handle, json, type Ctx } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Risk score history for the sparkline (at most 30 days). */
export const GET = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => {
  const { id } = await params;
  const rt = getRuntime();
  if (!rt.store.isKnownLine(id)) throw new AppError(404, 'not_found');
  return json(await rt.backend.lineScoreHistory(id, new Date(Date.now() - 29 * 24 * 3600_000).toISOString()));
});
