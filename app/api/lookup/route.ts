import { getRuntime } from '@/lib/runtime';
import { lookup } from '@/lib/inbox';
import { handle, json, readJson } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** iMessage lookup (I1). The browser debounces; a pending answer is repeated after retry_after. */
export const POST = handle(async (req: Request) => {
  const { handle: h, line_id } = await readJson<{ handle: string; line_id?: string }>(req);
  return json(await lookup(getRuntime(), h, line_id));
});
