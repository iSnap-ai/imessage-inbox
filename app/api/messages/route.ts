import { getRuntime } from '@/lib/runtime';
import { send, type SendRequest } from '@/lib/inbox';
import { checkFields, handle, json, readJson } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Send (§4.8). The body carries the client's idempotency key, held with the draft. */
export const POST = handle(async (req: Request) => {
  const body = await readJson<SendRequest>(req);
  checkFields(body as unknown as Record<string, unknown>, {
    key: 'string',
    chat_id: 'string',
    line_id: 'string',
    to: 'string',
    body: 'string',
    attachments: 'string[]',
    reply_to_message_id: 'string',
    effect: 'object',
    use_typing_indicator: 'boolean',
    ignore_quiet_hours: 'boolean',
    priority: 'boolean',
    cancel_on_reply: 'boolean',
    contact_origin: 'string',
  });
  if (body.effect) {
    // Its two fields, like the rest of the body: any other is ignored (P-8).
    const { type, name } = body.effect;
    checkFields({ type, name }, { type: 'string', name: 'string' }, 'effect.');
    body.effect = { type, name } as SendRequest['effect'];
  }
  return json(await send(getRuntime(), body), 202);
});
