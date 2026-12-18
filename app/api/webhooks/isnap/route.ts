import { after } from 'next/server';
import { getRuntime } from '@/lib/runtime';
import { receiveWebhook } from '@/lib/webhook';
import { processStored } from '@/lib/events/ingest';

// Exempt from app authentication (proxy.ts): the signature is the only authentication.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  const rt = getRuntime();
  const raw = await req.text(); // never req.json(): verification needs the exact bytes
  const result = receiveWebhook(raw, req.headers, rt.env.mode === 'live' ? rt.env.webhookSecrets : [], rt.store);
  if (result.process && result.eventId) {
    const eventId = result.eventId;
    after(() => processStored({ event_id: eventId, body: raw }, rt.deps));
  }
  return new Response(null, { status: result.status });
}
