import { getRuntime } from '@/lib/runtime';
import { handle, json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The last GET /v1/attention answer (refreshed by the jobs and on line events). */
export const GET = handle(async () => json(getRuntime().store.attention()));
