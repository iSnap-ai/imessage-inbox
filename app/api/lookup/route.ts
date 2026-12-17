import { getRuntime } from '@/lib/runtime';
import { lookup } from '@/lib/inbox';
import { handle, json, readJson } from '@/lib/http';
import type { LookupRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** iMessage lookup (I1). The browser debounces; a pending answer is repeated after retry_after. */
export const POST = handle(async (req: Request) => {
  const { handle: h, line_id } = await readJson<LookupRequest>(req);
  return json(await lookup(getRuntime(), h, line_id));
});
