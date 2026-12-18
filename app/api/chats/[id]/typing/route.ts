import { getRuntime } from '@/lib/runtime';
import { typing } from '@/lib/inbox';
import { handle, json, type Ctx } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Outgoing typing indicator (P-37). */
export const POST = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => json(await typing(getRuntime(), (await params).id, true)));
export const DELETE = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => json(await typing(getRuntime(), (await params).id, false)));
