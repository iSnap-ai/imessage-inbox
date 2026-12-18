import { getRuntime } from '@/lib/runtime';
import { liveStream } from '@/lib/live';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The browser's live channel: view-model patches as Server-Sent Events (P-27 to P-29). */
export function GET(req: Request): Response {
  const lastEventId = req.headers.get('last-event-id') ?? new URL(req.url).searchParams.get('since');
  return new Response(liveStream(getRuntime, lastEventId, req.signal), {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
