import { getRuntime } from '@/lib/runtime';
import { AppError, handle, json, type Ctx } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Line health (I10): the BYOD shape, or one of the two non-BYOD shapes. */
export const GET = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => {
  const { id } = await params;
  const rt = getRuntime();
  if (!rt.store.isKnownLine(id)) throw new AppError(404, 'not_found');
  return json(await rt.backend.lineHealth(id));
});
