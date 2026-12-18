import { getRuntime } from '@/lib/runtime';
import { threadPage } from '@/lib/inbox';
import { handle, json, type Ctx } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** One page of a thread, oldest first, ending before `before` (P-35). */
export const GET = handle(async (req: Request, { params }: Ctx<{ id: string }>) => {
  const before = new URL(req.url).searchParams.get('before');
  return json(await threadPage(getRuntime(), (await params).id, before));
});
