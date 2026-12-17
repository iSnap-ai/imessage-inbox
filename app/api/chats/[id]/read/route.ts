import { getRuntime } from '@/lib/runtime';
import { markUnread, openChat } from '@/lib/inbox';
import { handle, json, type Ctx } from '@/lib/http';
import type { ReadRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST: the chat was opened (or "Send read receipt" in manual mode). Clears the
 * local unread count and, per INBOX_READ_RECEIPTS, calls POST /v1/chats/{chat_id}/read once.
 */
export const POST = handle(async (req: Request, { params }: Ctx<{ id: string }>) => {
  const body = (await req.json().catch(() => ({}))) as ReadRequest;
  return json(await openChat(getRuntime(), (await params).id, { manual: Boolean(body.manual) }));
});

/** DELETE: "Mark unread", local only (C9). */
export const DELETE = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => json(markUnread(getRuntime(), (await params).id)));
