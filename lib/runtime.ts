import 'server-only';
import { getEnv, type Env } from '@/lib/env';
import { databaseFile, openDatabase } from '@/lib/store/db';
import { Store } from '@/lib/store/queries';
import { Bus, type BusChange } from '@/lib/events/bus';
import type { IngestDeps } from '@/lib/events/ingest';
import type { InboxBackend } from '@/lib/backend/types';
import { createBackend } from '@/lib/backend';
import { errCode, isBackendError } from '@/lib/backend/errors';
import { log } from '@/lib/log';

/**
 * The process-wide singletons: configuration, store, bus and backend. Kept on
 * globalThis because Next.js loads instrumentation and route handlers in
 * separate module graphs (and dev reloads modules); both must share them.
 */
export interface Runtime {
  env: Env;
  store: Store;
  bus: Bus;
  backend: InboxBackend;
  deps: IngestDeps;
  lines: LineSync;
  /** Background jobs pause until this time after a 429 rate_limit_exceeded (P-55). */
  pausedUntil: number;
  /** The last reconcile failed (P-58): the 5-minute job runs another. False during a run. */
  reconcileFailed: boolean;
  /** The reconcile that is running, if any. Here, not in its module: Next.js loads that twice (the jobs, the routes). */
  reconciling: { run: Promise<void>; again: boolean } | null;
  /** Webhook mode: the last read of the lines got a 401 (P-31). */
  keyRefused: boolean;
  stopJobs: (() => void) | null;
  publish(changes: BusChange[]): void;
}

/** listMine() and /v1/attention refreshes, debounced. */
export class LineSync {
  private lastRefresh = 0;
  private inflight: Promise<void> | null = null;

  constructor(private readonly rt: () => Runtime) {}

  /** Refreshes listMine() at most once every 30 s unless forced. */
  refresh(force = false): Promise<void> {
    if (this.inflight) return this.inflight;
    if (!force && Date.now() - this.lastRefresh < 30_000) return Promise.resolve();
    this.lastRefresh = Date.now();
    this.inflight = (async () => {
      const rt = this.rt();
      const marks = rt.store.protectionMarks();
      const lines = await rt.backend.listLines().catch((e) => {
        if (isBackendError(e) && e.status === 401) this.keyRefused(true);
        throw e;
      });
      this.keyRefused(false);
      const shown = rt.env.lineIds.length > 0 ? lines.filter((l) => rt.env.lineIds.includes(l.id)) : lines;
      const changed = rt.store.tx(() => rt.store.saveLineList(shown, marks));
      // The health of each BYOD line (its device features drive the gates),
      // and of any other line whose last event was a problem: the event that
      // ends it can be missed (P-38).
      for (const line of shown) {
        if (!line.byod && !rt.store.lineHasProblem(line.id)) continue;
        if (Date.now() < rt.pausedUntil) break;
        const mark = rt.store.lineHealthMark(line.id);
        const health = await rt.backend.lineHealth(line.id).catch(() => null);
        // Nothing read changes nothing, and an event that arrived during the read is newer.
        if (!health || health.kind === 'not_exposed' || rt.store.lineHealthMark(line.id) !== mark) continue;
        rt.store.saveLineHealth(line.id, health);
      }
      rt.publish(changed.map((id) => ({ kind: 'line', id })));
    })().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  /**
   * P-31: in webhook mode no stream reports a key that iSnap refuses, so this
   * read does, whoever asked for it: auth_error until a read succeeds.
   */
  private keyRefused(refused: boolean): void {
    const rt = this.rt();
    if (rt.env.mode !== 'live' || rt.env.events !== 'webhook' || rt.keyRefused === refused) return;
    rt.keyRefused = refused;
    rt.bus.publish({ type: 'status', status: { state: refused ? 'auth_error' : 'webhooks' } });
  }

  async refreshAttention(): Promise<void> {
    const rt = this.rt();
    const entries = await rt.backend.attention();
    const before = new Set(rt.store.attention().map((e) => e.line_id));
    rt.store.replaceAttention(entries);
    const ids = new Set([...before, ...entries.map((e) => e.line_id)]);
    rt.publish([...ids].filter((id) => rt.store.isKnownLine(id)).map((id) => ({ kind: 'line', id })));
  }
}

function createRuntime(env: Env, bus = new Bus(), db = openDatabase(env.dataDir, databaseFile(env.mode))): Runtime {
  const store = new Store(db);
  const backend = createBackend(env);
  const rt: Runtime = {
    env,
    store,
    bus,
    backend,
    pausedUntil: 0,
    reconcileFailed: false,
    reconciling: null,
    keyRefused: false,
    stopJobs: null,
    lines: undefined as unknown as LineSync,
    deps: undefined as unknown as IngestDeps,
    publish(changes) {
      const logged = store.tx(() => changes.map((change) => ({ seq: store.appendChange(change.kind, change.id), change })));
      for (const { seq, change } of logged) bus.publish({ type: 'change', seq, change });
    },
  };
  rt.lines = new LineSync(() => rt);
  rt.deps = {
    store,
    bus,
    getChat: (id) => backend.getChat(id),
    getMessage: (id) => backend.getMessage(id),
    refreshLines: () => rt.lines.refresh(),
    refreshAttention: () => void rt.lines.refreshAttention().catch((e) => log.warn('attention refresh failed', { code: errCode(e) })),
    // The archive: copy received files before they expire (off by default).
    onReceived: (message) => {
      if (env.archiveAttachments) void import('@/lib/sync/archive').then((m) => m.archiveReceived(rt, message));
    },
  };
  return rt;
}

export { errCode };

const g = globalThis as unknown as { __inboxRuntime?: Runtime };

export function getRuntime(): Runtime {
  g.__inboxRuntime ??= createRuntime(getEnv());
  return g.__inboxRuntime;
}

/**
 * Demo only: back to the seed. Keeps the bus, so open browser channels stay
 * connected and receive a resync.
 */
export function resetRuntime(): Runtime {
  const old = g.__inboxRuntime;
  old?.stopJobs?.();
  // P-61: a reset empties every table of the same store, in memory or under
  // INBOX_DATA_DIR. The change_log seq keeps counting, so a browser that
  // resumes with an id from before the reset misses nothing.
  old?.store.clearAll();
  const bus = old?.bus ?? new Bus();
  const env = getEnv();
  const backend = old?.backend;
  if (backend && 'reset' in backend && typeof backend.reset === 'function') backend.reset();
  const rt = createRuntime(env, bus, old?.store.db);
  if (backend) {
    rt.backend = backend;
    rt.deps.getChat = (id) => backend.getChat(id);
    rt.deps.getMessage = (id) => backend.getMessage(id);
  }
  g.__inboxRuntime = rt;
  return rt;
}
