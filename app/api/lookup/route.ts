import { getRuntime } from '@/lib/runtime';
import { lookup } from '@/lib/inbox';
import { checkFields, handle, json, readJson } from '@/lib/http';
import type { LookupRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** iMessage lookup (P-46). The browser debounces; a pending answer is repeated after retry_after. */
export const POST = handle(async (req: Request) => {
  const body = await readJson<LookupRequest>(req);
  checkFields(body as unknown as Record<string, unknown>, { handle: 'string', line_id: 'string' });
  const { handle: h, line_id } = body;
  return json(await lookup(getRuntime(), h, line_id));
});
