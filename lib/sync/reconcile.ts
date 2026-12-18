import 'server-only';
import type { Runtime } from '@/lib/runtime';
import type { BusChange } from '@/lib/events/bus';
import { applyRemoteMessage } from '@/lib/events/reducer';
import { log } from '@/lib/log';

/**
 * Reconcile (spec §4.6, "how to reconcile" in the docs' event catalog). Runs
 * after every stream (re)open; in webhook mode once at start, and when a
 * person asks for it (Catch up now). A run that fails is followed by another
 * after the next 5-minute refresh that succeeds, until one does (P-58).
 * The stream sends nothing from before it opened, and without a subscription
 * the events feed is empty, so the catch-up rereads resources:
 *
 * 1. t0 = now; since = last_synced_at − 10 min.
 * 2. Chats changed since then (the first run walks up to CHAT_SYNC_MAX chats).
 * 3. Per line: messages since then, within the message budget.
 * 4. Outbound messages not final and younger than 72 h: re-read up to 50, open
 *    chats first. A `since` on created_at misses status changes to older ones.
 * 5. Refresh listMine() and /v1/attention.
 * 6. Save last_synced_at = t0 only after success.
 */
export function reconcile(rt: Runtime, openChatIds: string[] = []): Promise<void> {
  if (rt.reconciling) {
    rt.reconciling.again = true;
    return rt.reconciling.run;
  }
  const current = { run: Promise.resolve(), again: false };
  rt.reconciling = current;
  current.run = (async () => {
    do {
      current.again = false;
      await reconcileOnce(rt, openChatIds);
    } while (current.again);
  })().finally(() => {
    rt.reconciling = null;
  });
  return current.run;
}

async function reconcileOnce(rt: Runtime, openChatIds: string[]): Promise<void> {
  const { store, backend, bus, env } = rt;
  const t0 = new Date().toISOString();
  const last = store.getState('last_synced_at');
  const firstRun = !last;
  const since = new Date((last ? Date.parse(last) : Date.now() - 72 * 3600_000) - 10 * 60_000).toISOString();
  bus.setSyncing(true);
  rt.reconcileFailed = false;
  const started = Date.now();
  try {
    await rt.lines.refresh(true);
    const lineIds = store.lineViews(env.lineIds).filter((l) => l.in_list).map((l) => l.id);

    // 2. Chats.
    const changes: BusChange[] = [];
    let walked = 0;
    let cursor: string | null = null;
    do {
      const page = await backend.listChats(firstRun ? { cursor: cursor ?? undefined, limit: 100 } : { since, cursor: cursor ?? undefined, limit: 100 });
      store.tx(() => {
        for (const chat of page.items) {
          if (lineIds.length > 0 && !lineIds.includes(chat.line_id) && !store.isKnownLine(chat.line_id)) continue;
          store.upsertChat(chat);
          changes.push({ kind: 'chat', id: chat.id });
        }
      });
      walked += page.items.length;
      cursor = page.next_cursor;
      if (firstRun && walked >= env.chatSyncMax) {
        store.setState('chats_cursor', cursor);
        break;
      }
    } while (cursor);
    if (firstRun) {
      // Chats move during a walk: list again from before it started, every page.
      const since = new Date(Date.parse(t0) - 60_000).toISOString();
      let next: string | undefined;
      do {
        const moved = await backend.listChats({ since, cursor: next, limit: 100 });
        store.tx(() => moved.items.forEach((chat) => store.upsertChat(chat)));
        next = moved.next_cursor ?? undefined;
      } while (next);
    }

    // 3. Messages per line.
    for (const lineId of lineIds) {
      let mCursor: string | null = null;
      do {
        const page = await backend.listMessages({ line_id: lineId, since, cursor: mCursor ?? undefined, limit: 100 });
        store.tx(() => {
          for (const m of page.items) changes.push(...applyRemoteMessage(store, m, { countUnread: !firstRun }));
        });
        mCursor = page.next_cursor;
      } while (mCursor);
    }

    // 4. Status changes to older outbound messages.
    for (const m of store.nonFinalOutbound(50, openChatIds)) {
      const fresh = await backend.getMessage(m.id);
      if (fresh) store.tx(() => changes.push(...applyRemoteMessage(store, fresh)));
    }

    // 5. Attention.
    await rt.lines.refreshAttention();

    rt.publish(dedupe(changes));
    store.setState('last_synced_at', t0);
    log.info('reconcile done', { duration_ms: Date.now() - started, count: changes.length });
  } catch (e) {
    rt.reconcileFailed = true;
    log.warn('reconcile failed', { code: typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : 'error' });
  } finally {
    bus.setSyncing(false);
  }
}

function dedupe(changes: BusChange[]): BusChange[] {
  const seen = new Set<string>();
  return changes.filter((c) => {
    const k = `${c.kind}:${c.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
