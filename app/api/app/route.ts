import { getRuntime } from '@/lib/runtime';
import { appInfo, lines } from '@/lib/inbox';
import { handle, json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What the browser needs at start: the mode, the lines and the connection status. */
export const GET = handle(async () => {
  const rt = getRuntime();
  return json({ app: appInfo(rt), lines: lines(rt), status: rt.bus.currentStatus() });
});
