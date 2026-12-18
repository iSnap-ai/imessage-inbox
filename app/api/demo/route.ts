import { getRuntime, resetRuntime } from '@/lib/runtime';
import { startJobs } from '@/lib/sync/jobs';
import { DemoBackend } from '@/lib/backend/demo/backend';
import { resetInboxState } from '@/lib/inbox';
import { AppError, handle, json, readJson } from '@/lib/http';
import type { DemoRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Demo controls. Refused outside demo mode. */
function demo(): DemoBackend {
  const rt = getRuntime();
  if (rt.env.mode !== 'demo' || !(rt.backend instanceof DemoBackend || 'simulateInbound' in rt.backend)) throw new AppError(404, 'not_found');
  return rt.backend as DemoBackend;
}

/** The demo backend's record of write calls (for tests: one markRead per open). */
export const GET = handle(async () => json({ calls: demo().calls }));

export const POST = handle(async (req: Request) => {
  demo();
  const body = await readJson<DemoRequest>(req);
  if (body.action === 'reset') {
    resetInboxState();
    const rt = resetRuntime();
    startJobs(rt);
    for (let i = 0; i < 100 && !rt.store.getState('last_synced_at'); i += 1) await new Promise((r) => setTimeout(r, 30));
    rt.bus.publish({ type: 'resync' });
    return json({ ok: true });
  }
  if (body.action === 'inbound' && typeof body.chat_id === 'string' && body.chat_id) return json(await demo().simulateInbound(body.chat_id));
  throw new AppError(400, 'validation_failed');
});
