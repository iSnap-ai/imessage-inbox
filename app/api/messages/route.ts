import { getRuntime } from '@/lib/runtime';
import { send, type SendRequest } from '@/lib/inbox';
import { handle, json, readJson } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Send (§4.8). The body carries the client's idempotency key, held with the draft. */
export const POST = handle(async (req: Request) => json(await send(getRuntime(), await readJson<SendRequest>(req)), 202));
