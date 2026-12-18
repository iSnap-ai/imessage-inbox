import { getRuntime } from '@/lib/runtime';
import { listChats } from '@/lib/inbox';
import { checkFields, handle, json, readOptionalJson } from '@/lib/http';
import type { ChatFilter } from '@/lib/store/queries';
import type { ChatListRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The conversation list, paged from the local store (P-34). Search terms never go in a URL: see POST. */
export const GET = handle(async (req: Request) => {
  const p = new URL(req.url).searchParams;
  const filter = (['all', 'unread', 'health'].includes(p.get('filter') ?? '') ? p.get('filter') : 'all') as ChatFilter;
  return json(listChats(getRuntime(), { line: p.get('line'), filter, cursor: p.get('cursor') }));
});

/** The same list with a local search by name or number (terms in the body). */
export const POST = handle(async (req: Request) => {
  const body = await readOptionalJson<ChatListRequest>(req);
  checkFields(body as Record<string, unknown>, { line: 'string', filter: 'string', search: 'string', cursor: 'string' });
  return json(listChats(getRuntime(), { line: body.line ?? null, filter: body.filter, search: body.search, cursor: body.cursor ?? null }));
});
