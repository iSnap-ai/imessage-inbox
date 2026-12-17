import { getRuntime } from '@/lib/runtime';
import { lineQueue } from '@/lib/inbox';
import { handle, json, type Ctx } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The line's queue (I10): held and queued items, Cancel only on message items. */
export const GET = handle(async (req: Request, { params }: Ctx<{ id: string }>) => {
  const { id } = await params;
  const status = new URL(req.url).searchParams.get('status');
  return json(await lineQueue(getRuntime(), id, status === 'queued' || status === 'scheduled' ? status : undefined));
});
