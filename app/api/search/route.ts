import { getRuntime } from '@/lib/runtime';
import { search } from '@/lib/inbox';
import { handle, json, readJson } from '@/lib/http';
import type { SearchRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Local message search (O19): only what this inbox stored. Terms in the body, never in a URL. */
export const POST = handle(async (req: Request) => {
  const { terms } = await readJson<SearchRequest>(req);
  return json(search(getRuntime(), String(terms ?? '')));
});
