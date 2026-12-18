import { getRuntime } from '@/lib/runtime';
import { reconcile } from '@/lib/sync/reconcile';
import { AppError, handle, json, readJson } from '@/lib/http';
import type { WebhookActionRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Subscriptions and their failed deliveries (I14). Never request_body_snippet. */
export const GET = handle(async () => {
  const rt = getRuntime();
  const subscriptions = await rt.backend.webhooks.list();
  const deliveries = await Promise.all(subscriptions.map((w) => rt.backend.webhooks.deliveries(w.id, 'failed').catch(() => [])));
  return json({ mode: rt.env.events, subscriptions: subscriptions.map((w, i) => ({ ...w, failed: deliveries[i] })) });
});

/** Replay a delivery, or turn an Inactive subscription on. Both behind a confirmation in the UI. */
export const POST = handle(async (req: Request) => {
  const rt = getRuntime();
  const body = await readJson<WebhookActionRequest>(req);
  const text = (v: unknown): v is string => typeof v === 'string' && v !== '';
  if (body.action === 'replay' && text(body.id) && text(body.delivery_id)) await rt.backend.webhooks.replay(body.id, body.delivery_id);
  else if (body.action === 'activate' && text(body.id)) await rt.backend.webhooks.setActive(body.id, true);
  else if (body.action === 'reconcile') await reconcile(rt);
  else throw new AppError(400, 'validation_failed');
  return json({ ok: true });
});
