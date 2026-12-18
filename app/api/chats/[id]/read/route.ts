import { getRuntime } from '@/lib/runtime';
import { markUnread, openChat } from '@/lib/inbox';
import { checkFields, handle, json, readOptionalJson, type Ctx } from '@/lib/http';
import type { ReadRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST: the chat was opened (or "Send read receipt" in manual mode). Clears the
 * local unread count and, per INBOX_READ_RECEIPTS, calls POST /v1/chats/{chat_id}/read once.
 */
export const POST = handle(async (req: Request, { params }: Ctx<{ id: string }>) => {
  const body = await readOptionalJson<ReadRequest>(req);
  checkFields(body as Record<string, unknown>, { manual: 'boolean' });
  return json(await openChat(getRuntime(), (await params).id, { manual: body.manual === true }));
});

/** DELETE: "Mark unread", local only (P-36). */
export const DELETE = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => json(markUnread(getRuntime(), (await params).id)));
