import { getRuntime } from '@/lib/runtime';
import { search } from '@/lib/inbox';
import { checkFields, handle, json, readJson } from '@/lib/http';
import type { SearchRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Local message search (O19): only what this inbox stored. Terms in the body, never in a URL. */
export const POST = handle(async (req: Request) => {
  const body = await readJson<SearchRequest>(req);
  checkFields(body as unknown as Record<string, unknown>, { terms: 'string' });
  return json(search(getRuntime(), body.terms ?? ''));
});
