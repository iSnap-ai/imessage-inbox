import { getRuntime } from '@/lib/runtime';
import { handle, json, type Ctx } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Attachment status: uploading, transcoding, ready or failed (no download_url). */
export const GET = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => json(await getRuntime().backend.getAttachment((await params).id)));
