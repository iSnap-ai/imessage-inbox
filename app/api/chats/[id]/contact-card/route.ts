import { getRuntime } from '@/lib/runtime';
import { shareCard } from '@/lib/inbox';
import { checkFields, handle, json, readJson, type Ctx } from '@/lib/http';
import type { ContactCardRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Share a contact card (P-46). The client holds the key; a repeat after queueing is a 409. */
export const POST = handle(async (req: Request, { params }: Ctx<{ id: string }>) => {
  const body = await readJson<ContactCardRequest>(req);
  checkFields(body as unknown as Record<string, unknown>, { key: 'string', card: 'object' });
  // A missing card counts as an empty one: its checks answer (P-32).
  const card = body.card ?? {};
  checkFields(card as unknown as Record<string, unknown>, { first_name: 'string', last_name: 'string', phone_numbers: 'string[]', emails: 'string[]', organization: 'string', note: 'string', ignore_quiet_hours: 'boolean' }, 'card.');
  return json(await shareCard(getRuntime(), (await params).id, card as ContactCardRequest['card'], body.key), 202);
});
