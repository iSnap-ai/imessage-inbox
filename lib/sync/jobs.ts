import 'server-only';
import type { Runtime } from '@/lib/runtime';
import { errCode } from '@/lib/runtime';
import type { EventSourceStatus } from '@/lib/backend/types';
import { ingestRaw } from '@/lib/events/ingest';
import { reconcile } from './reconcile';
import { log } from '@/lib/log';

/**
 * Background jobs, started once per process from instrumentation.ts:
 * the event source (stream, webhook drain or demo simulator), reconcile after
 * every (re)open, the lines refresh every 5 minutes, retention and the
 * events_seen trim. Jobs pause after a 429 rate_limit_exceeded (§4.3).
 */
export function startJobs(rt: Runtime): void {
  if (rt.stopJobs) return;
  const timers: ReturnType<typeof setInterval>[] = [];
  let source: { stop(): void } | null = null;
  let stopped = false;
  rt.stopJobs = () => {
    stopped = true;
    source?.stop();
    timers.forEach(clearInterval);
  };

  const paused = () => Date.now() < rt.pausedUntil;
  const every = (ms: number, job: string, fn: () => Promise<unknown>) => {
    timers.push(
      setInterval(() => {
        if (paused() || stopped) return;
        fn().catch((e) => log.warn('job failed', { job, code: errCode(e) }));
      }, ms),
    );
  };

  const onStatus = (s: EventSourceStatus) => {
    switch (s.state) {
      case 'opened':
        void reconcile(rt);
        break;
      case 'live':
        rt.bus.publish({ type: 'status', status: { state: rt.env.mode === 'live' && rt.env.events === 'webhook' ? 'webhooks' : 'live' } });
        break;
      case 'reconnecting':
      case 'auth_error':
        rt.bus.publish({ type: 'status', status: { state: s.state } });
        break;
      case 'stream_limit':
        rt.bus.publish({ type: 'status', status: { state: 'stream_limit', retry_after_s: s.retryAfterS } });
        break;
      case 'rate_limited':
        rt.pausedUntil = Math.max(rt.pausedUntil, Date.now() + s.retryAfterS * 1000);
        rt.bus.publish({ type: 'status', status: { state: 'stream_limit', retry_after_s: s.retryAfterS } });
        break;
    }
  };
  // A 429 rate_limit_exceeded on any call pauses the jobs, from the first
  // lines refresh on (before the event source starts too).
  rt.backend.onRateLimited?.((retryAfterS) => onStatus({ state: 'rate_limited', retryAfterS }));

  void (async () => {
    try {
      await rt.lines.refresh(true);
    } catch (e) {
      log.warn('first lines refresh failed', { code: errCode(e) });
      if (errCode(e) === 'unauthorized') rt.bus.publish({ type: 'status', status: { state: 'auth_error' } });
    }
    await drainInbox(rt);
    if (stopped) return;
    source = rt.backend.startEvents(async (raw) => {
      await ingestRaw(raw, rt.deps).catch((e) => log.warn('ingest failed', { code: errCode(e) }));
    }, onStatus, {
      isSeen: (id) => rt.store.isSeen(id),
      getState: (key) => rt.store.getState(key),
      setState: (key, value) => rt.store.setState(key, value),
      pausedUntil: () => rt.pausedUntil,
    });
  })();

  every(5 * 60_000, 'lines', async () => {
    await rt.lines.refresh(true);
    await rt.lines.refreshAttention();
  });
  every(60 * 60_000, 'trim', async () => trim(rt));
  every(24 * 60 * 60_000, 'retention', async () => retention(rt));
  every(60_000, 'drain', async () => drainInbox(rt));
  retention(rt);
}

/** Verified webhook bodies left from before a restart are processed now (§4.6). */
export async function drainInbox(rt: Runtime): Promise<void> {
  for (const row of rt.store.inboxEvents()) {
    try {
      await ingestRaw(row.body, rt.deps);
      rt.store.deleteInboxEvent(row.event_id);
    } catch (e) {
      log.warn('pending webhook failed', { event_id: row.event_id, code: errCode(e) });
    }
  }
}

function trim(rt: Runtime): void {
  rt.store.trimSeen(new Date(Date.now() - 7 * 24 * 3600_000).toISOString());
  rt.store.trimPendingSends(new Date(Date.now() - 72 * 3600_000).toISOString());
}

function retention(rt: Runtime): void {
  const cut = new Date(Date.now() - rt.env.retentionDays * 24 * 3600_000).toISOString();
  const n = rt.store.purgeMessages(cut);
  if (n > 0) log.info('retention purge', { count: n });
  if (rt.env.archiveAttachments) void import('./archive').then((m) => m.purgeArchived(rt, cut));
}
