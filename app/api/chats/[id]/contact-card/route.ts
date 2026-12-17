import { getRuntime } from '@/lib/runtime';
import { shareCard } from '@/lib/inbox';
import { handle, json, readJson, type Ctx } from '@/lib/http';
import type { CardInput } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Share a contact card (O6). The client holds the key; a repeat after queueing is a 409. */
export const POST = handle(async (req: Request, { params }: Ctx<{ id: string }>) => {
  const body = await readJson<{ key: string; card: CardInput }>(req);
  return json(await shareCard(getRuntime(), (await params).id, body.card, body.key), 202);
});
