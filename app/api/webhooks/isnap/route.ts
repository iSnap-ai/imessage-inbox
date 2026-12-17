import { after } from 'next/server';
import { getRuntime, errCode } from '@/lib/runtime';
import { receiveWebhook } from '@/lib/webhook';
import { ingestRaw } from '@/lib/events/ingest';
import { log } from '@/lib/log';

// Exempt from app authentication (proxy.ts): the signature is the only authentication.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  const rt = getRuntime();
  const raw = await req.text(); // never req.json(): verification needs the exact bytes
  const result = receiveWebhook(raw, req.headers, rt.env.mode === 'live' ? rt.env.webhookSecrets : [], rt.store);
  if (result.process && result.eventId) {
    const eventId = result.eventId;
    after(async () => {
      try {
        await ingestRaw(raw, rt.deps);
        rt.store.deleteInboxEvent(eventId);
      } catch (e) {
        log.warn('webhook processing failed', { event_id: eventId, code: errCode(e) });
      }
    });
  }
  return new Response(null, { status: result.status });
}
