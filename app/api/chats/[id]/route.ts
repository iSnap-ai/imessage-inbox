import { getRuntime } from '@/lib/runtime';
import { chatOrThrow } from '@/lib/inbox';
import { handle, json, type Ctx } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => json(chatOrThrow(getRuntime(), (await params).id)));
