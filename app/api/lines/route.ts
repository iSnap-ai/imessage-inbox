import { getRuntime } from '@/lib/runtime';
import { lines } from '@/lib/inbox';
import { handle, json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handle(async () => json(lines(getRuntime())));
