import { getRuntime } from '@/lib/runtime';
import { handle, json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** API status (O15) and the fleet benchmark (O16) for the footer and settings. */
export const GET = handle(async (req: Request) => {
  const rt = getRuntime();
  const withFleet = new URL(req.url).searchParams.get('fleet') === '1';
  const [api, fleet] = await Promise.all([
    rt.backend.apiStatus().catch(() => ({ status: 'unknown', version: null })),
    withFleet ? rt.backend.fleet().catch(() => null) : Promise.resolve(null),
  ]);
  return json({ connection: rt.bus.currentStatus(), api, fleet });
});
