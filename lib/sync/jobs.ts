import 'server-only';
import type { Runtime } from '@/lib/runtime';
import { errCode } from '@/lib/runtime';
import type { EventSourceStatus } from '@/lib/backend/types';
import { ingestRaw, processStored } from '@/lib/events/ingest';
import { reconcile } from './reconcile';
import { log } from '@/lib/log';
import { timerMs, waitSeconds } from '@/lib/wait';

/**
 * Background jobs, started once per process from instrumentation.ts:
 * the event source (stream, webhook drain or demo simulator), reconcile after
 * every (re)open, the lines refresh every 5 minutes (then a reconcile, when
 * the last one failed), retention and the events_seen trim. Jobs pause after
 * a 429 rate_limit_exceeded (P-55).
 */
export function startJobs(rt: Runtime): void {
  if (rt.stopJobs) return;
  const timers: ReturnType<typeof setInterval>[] = [];
  let source: { stop(): void } | null = null;
  let stopped = false;
  let catchUpTimer: ReturnType<typeof setTimeout> | undefined;
  rt.stopJobs = () => {
    stopped = true;
    source?.stop();
    timers.forEach(clearInterval);
    clearTimeout(catchUpTimer);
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

  /**
   * The event source opened: reconcile. Like every job it does not start while
   * paused (P-58). The stream waits for the pause before it opens, webhook
   * mode does not.
   */
  const catchUp = () => {
    clearTimeout(catchUpTimer); // one waits at a time, however often the source opens
    if (stopped) return;
    if (!paused()) return void reconcile(rt);
    catchUpTimer = setTimeout(catchUp, timerMs(rt.pausedUntil - Date.now()));
  };

  /** A 429 rate_limit_exceeded: its retry_after, or 60 s when it gives none that makes sense. pausedUntil stays a time. */
  const pause = (retryAfterS: unknown) => {
    rt.pausedUntil = Math.max(rt.pausedUntil, Date.now() + (waitSeconds(retryAfterS) ?? 60) * 1000);
  };

  // P-31: the status says how events reach the inbox, and whether iSnap accepts
  // the key. Only the event source sets it, and in webhook mode the lines refresh.
  const onStatus = (s: EventSourceStatus) => {
    switch (s.state) {
      case 'opened':
        catchUp();
        break;
      case 'live':
        if (rt.keyRefused) break; // webhook mode: auth_error stays until the key works again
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
        pause(s.retryAfterS);
        rt.bus.publish({ type: 'status', status: { state: 'stream_limit', retry_after_s: s.retryAfterS } });
        break;
    }
  };
  // A 429 rate_limit_exceeded on any other call pauses the jobs, from the
  // first lines refresh on (before the event source starts too). It does not
  // change the status: an open stream stays live, webhooks still arrive.
  rt.backend.onRateLimited?.(pause);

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
    // iSnap answers again: make up for a reconcile that failed (P-58).
    if (rt.reconcileFailed && !paused() && !stopped) await reconcile(rt);
  });
  every(60 * 60_000, 'trim', async () => trim(rt));
  every(24 * 60 * 60_000, 'retention', async () => retention(rt));
  every(60_000, 'drain', async () => drainInbox(rt));
  retention(rt);
}

/**
 * At start and every 60 s: the stored event bodies that can run now. Webhooks
 * left from before a restart or whose processing failed (P-53), and messages
 * typed on the device that were kept (P-49).
 */
export async function drainInbox(rt: Runtime): Promise<void> {
  for (const row of rt.store.inboxEvents()) await processStored(row, rt.deps);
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
