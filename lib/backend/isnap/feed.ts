import 'server-only';
import type { ISnapClient } from '@isnap/sdk';
import { stamp } from '@/lib/timestamps';

/**
 * Events feed catch-up, webhook mode only (P-57; docs: webhooks
 * "Pulling events"). Every ISNAP_FEED_POLL_SECONDS:
 *
 * 1. Note start = now.
 * 2. Walk GET /v1/webhooks/events (webhooks.events) since feed_last_start − 10 min, every page.
 * 3. Keep items whose event_id is not in events_seen; process them oldest first,
 *    those of the same time in the reverse order of the list.
 * 4. Save feed_last_start = start only after a complete walk.
 *
 * The feed covers 72 h, lists newest first, and holds only events that
 * matched an active, unsuspended subscription.
 */
export interface FeedContext {
  isSeen(eventId: string): boolean;
  getState(key: string): string | null;
  setState(key: string, value: string): void;
  sink(raw: string): Promise<void>;
}

export async function pollFeed(client: ISnapClient, ctx: FeedContext): Promise<number> {
  const start = new Date().toISOString();
  const last = ctx.getState('feed_last_start');
  const sinceMs = last ? Date.parse(last) - 10 * 60_000 : Date.now() - 71 * 3600_000;
  const fresh: { created_at: string; raw: string }[] = [];
  for await (const item of client.webhooks.events({ since: new Date(sinceMs).toISOString() })) {
    if (!ctx.isSeen(item.event_id)) fresh.push({ created_at: stamp(item.created_at), raw: JSON.stringify(item) });
  }
  // The sort is stable and the list is newest first: turned round, two events of one time run in their own order.
  fresh.reverse().sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const item of fresh) await ctx.sink(item.raw);
  ctx.setState('feed_last_start', start);
  return fresh.length;
}
