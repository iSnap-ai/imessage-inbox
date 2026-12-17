import { getRuntime } from '@/lib/runtime';
import { chatOrThrow } from '@/lib/inbox';
import { handle, json, type Ctx } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Group members (I7). A non-group chat returns its one contact. */
export const GET = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => {
  const rt = getRuntime();
  const chat = chatOrThrow(rt, (await params).id);
  return json(await rt.backend.participants(chat.id));
});
