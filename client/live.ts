'use client';
import { useSyncExternalStore } from 'react';
import type { AppInfo, ChatView, LivePatch, LiveStatus, LineView, MessageView } from '@/lib/view';
import { api } from './api';

/**
 * The browser's one state store, read with useSyncExternalStore.
 * It holds what the server sent: lines, chats, messages, typing, connection.
 * Live patches arrive on one EventSource (/api/live); a reconnecting
 * EventSource resumes with Last-Event-ID, and `resync` refetches.
 *
 * Responses are numbered per kind: a response older than one already applied
 * is dropped, so a slow answer never overwrites a newer one. And an answer
 * never overwrites a chat, message or line that a live patch changed after
 * the request left (`stamp()`): the patch is at least as new, and any later
 * change comes as a patch too.
 */
export interface PendingSend {
  key: string;
  chatId: string;
  lineId: string;
  to: string;
  body: string;
  attachmentIds: string[];
  attachmentNames: string[];
  replyTo: string | null;
  options: Record<string, unknown>;
  state: 'sending' | 'failed';
  error: import('./api').ApiError | null;
  createdAt: string;
}

export interface LiveState {
  app: AppInfo | null;
  lines: LineView[];
  chats: Record<string, ChatView>;
  messages: Record<string, MessageView>;
  /** Per chat: whether older pages remain on the server. */
  threads: Record<string, { hasMore: boolean; loaded: boolean }>;
  typing: Record<string, { handle: string | null; until: number }>;
  connection: LiveStatus;
  /** Bumped by quota.invalidate: QuotaMeter refetches. */
  quotaVersion: Record<string, number>;
  pending: Record<string, PendingSend>;
  /** Bumped by `resync`: lists and threads refetch. */
  epoch: number;
}

let state: LiveState = {
  app: null,
  lines: [],
  chats: {},
  messages: {},
  threads: {},
  typing: {},
  connection: { state: 'reconnecting' },
  quotaVersion: {},
  pending: {},
  epoch: 0,
};

const listeners = new Set<() => void>();

function set(next: Partial<LiveState>): void {
  state = { ...state, ...next };
  for (const fn of listeners) fn();
}

export const liveStore = {
  get: () => state,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  set,
};

export function useLive(): LiveState {
  return useSyncExternalStore(liveStore.subscribe, liveStore.get, liveStore.get);
}

// ── response numbering ──────────────────────────────────────────────────────
const latest = new Map<string, number>();

/** Starts a numbered request of a kind; `isLatest()` says whether it may still be applied. */
export function numbered(kind: string): { isLatest: () => boolean } {
  const n = (latest.get(kind) ?? 0) + 1;
  latest.set(kind, n);
  return { isLatest: () => latest.get(kind) === n };
}

// ── freshness stamps ────────────────────────────────────────────────────────
let clock = 0;
const touched = { chat: new Map<string, number>(), message: new Map<string, number>(), line: new Map<string, number>(), connection: 0 };

/** Taken when a request leaves: what it brings back is passed with this stamp. */
export function stamp(): number {
  return clock;
}

/** True when a live patch (or a local fact) changed this entity after `since`. */
function newerThan(map: Map<string, number>, id: string, since: number | undefined): boolean {
  return since !== undefined && (map.get(id) ?? 0) > since;
}

function touch(map: Map<string, number>, ids: string[]): void {
  for (const id of ids) map.set(id, ++clock);
}

// ── mutations ───────────────────────────────────────────────────────────────
/**
 * Chats from an answer (`since`: the request's stamp) or from a live patch
 * (no stamp: always applied, and newer than any request still out).
 */
export function upsertChats(chats: ChatView[], since?: number): void {
  const fresh = chats.filter((c) => !newerThan(touched.chat, c.id, since));
  if (fresh.length === 0) return;
  if (since === undefined) touch(touched.chat, fresh.map((c) => c.id));
  const next = { ...state.chats };
  for (const c of fresh) next[c.id] = c;
  set({ chats: next });
}

export function upsertMessages(messages: MessageView[], since?: number): void {
  const fresh = messages.filter((m) => !newerThan(touched.message, m.id, since));
  if (fresh.length === 0) return;
  if (since === undefined) touch(touched.message, fresh.map((m) => m.id));
  const next = { ...state.messages };
  for (const m of fresh) next[m.id] = m;
  set({ messages: next, pending: dropMatchedPending(next) });
}

/**
 * The thread's open answered: the server cleared the chat's unread count. A
 * patch can be missed (it went before the live channel connected) or be
 * overtaken by an older list answer, so the chat is set read here too, unless
 * a patch changed it after the open left (that patch is newer).
 */
export function markChatRead(chatId: string, since: number): void {
  const chat = state.chats[chatId];
  if (!chat || chat.unread === 0 || newerThan(touched.chat, chatId, since)) return;
  touch(touched.chat, [chatId]);
  set({ chats: { ...state.chats, [chatId]: { ...chat, unread: 0 } } });
}

/** An optimistic bubble disappears once a message with its key (metadata.inbox_send_id) exists. */
function dropMatchedPending(messages: Record<string, MessageView>): Record<string, PendingSend> {
  const keys = new Set(Object.values(messages).map((m) => m.inbox_send_id).filter(Boolean));
  const pending = { ...state.pending };
  let changed = false;
  for (const key of Object.keys(pending)) {
    if (keys.has(key) && pending[key]!.state === 'sending') {
      delete pending[key];
      changed = true;
    }
  }
  return changed ? pending : state.pending;
}

export function setThread(chatId: string, meta: { hasMore: boolean; loaded: boolean }): void {
  set({ threads: { ...state.threads, [chatId]: meta } });
}

/**
 * Lines from an answer: the whole list (`/api/app`) or some lines (a PATCH).
 * A line a patch changed after `since` keeps the patched copy.
 */
export function upsertLines(lines: LineView[], since: number, opts: { whole?: boolean } = {}): void {
  const byId = new Map(state.lines.map((l) => [l.id, l]));
  const pick = (l: LineView) => (newerThan(touched.line, l.id, since) ? (byId.get(l.id) ?? l) : l);
  let next: LineView[];
  if (opts.whole) {
    next = lines.map(pick);
    const listed = new Set(lines.map((l) => l.id));
    for (const l of state.lines) if (!listed.has(l.id) && newerThan(touched.line, l.id, since)) next.push(l);
  } else {
    const given = new Map(lines.map((l) => [l.id, pick(l)]));
    next = state.lines.map((l) => given.get(l.id) ?? l);
    for (const [id, l] of given) if (!byId.has(id)) next.push(l);
  }
  set({ lines: next });
}

function setConnection(status: LiveStatus): void {
  touched.connection = ++clock;
  set({ connection: status });
}

export function setPending(p: PendingSend | null, key?: string): void {
  const pending = { ...state.pending };
  if (p) pending[p.key] = p;
  else if (key) delete pending[key];
  set({ pending });
  persistFailed(pending);
}

function applyPatch(p: LivePatch): void {
  switch (p.type) {
    case 'message.upsert':
      upsertMessages([p.message]);
      break;
    case 'chat.upsert':
      upsertChats([p.chat]);
      break;
    case 'reactions': {
      const m = state.messages[p.message_id];
      if (m) upsertMessages([{ ...m, reactions: p.reactions }]);
      break;
    }
    case 'typing': {
      const typing = { ...state.typing };
      // Expire after 20 s with no `stopped`.
      if (p.typing) typing[p.chat_id] = { handle: p.handle, until: Date.now() + 20_000 };
      else delete typing[p.chat_id];
      set({ typing });
      break;
    }
    case 'line.status':
      touch(touched.line, [p.line.id]);
      set({ lines: state.lines.some((l) => l.id === p.line.id) ? state.lines.map((l) => (l.id === p.line.id ? p.line : l)) : [...state.lines, p.line] });
      break;
    case 'quota.invalidate':
      set({ quotaVersion: { ...state.quotaVersion, [p.line_id]: (state.quotaVersion[p.line_id] ?? 0) + 1 } });
      break;
    case 'connection':
      setConnection(p.status);
      break;
    case 'resync':
      resync();
      break;
  }
}

/** Reload `/api/app`, and the lists and threads on screen (they watch `epoch`). */
function resync(): void {
  void loadApp().catch(() => undefined);
  set({ epoch: state.epoch + 1 });
}

// ── start-up and the live channel ───────────────────────────────────────────
let source: EventSource | null = null;
let started = false;
let opened = 0;
/** Written by the tab that signs out; the others hear of it through the `storage` event. */
export const SIGNED_OUT_KEY = 'inbox:signed-out';
/** The last change seq seen on a data frame: a manual reconnect resumes from it. */
let lastEventId = '';

export async function loadApp(): Promise<void> {
  const req = numbered('app');
  const since = stamp();
  const data = await api.app();
  if (!req.isLatest()) return;
  upsertLines(data.lines, since, { whole: true });
  set({ app: data.app });
  if (touched.connection <= since) setConnection(data.status);
}

export function startLive(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  restoreFailed();
  // Signed out in another tab: the messages, the live channel and the failed sends of this one go too.
  window.addEventListener('storage', (e) => {
    if (e.key !== SIGNED_OUT_KEY) return;
    clearFailed();
    window.location.replace('/login');
  });
  void loadApp().catch(() => undefined);
  connect();
  // Typing dots expire on their own.
  setInterval(() => {
    const now = Date.now();
    const expired = Object.entries(state.typing).filter(([, t]) => t.until < now);
    if (expired.length) {
      const typing = { ...state.typing };
      for (const [id] of expired) delete typing[id];
      set({ typing });
    }
  }, 2_000);
}

/**
 * Opens the live channel. The first answer to a channel opened without a
 * resume point is a bare `id:` frame, which EventSource keeps for its own
 * reconnects but never hands to `onmessage`. So a channel this page opens
 * again with no seq seen resumes from nothing: once its first frame arrives
 * (the server is then subscribed), everything on screen is loaded again.
 */
function connect(): void {
  const resumeFrom = lastEventId;
  const blind = opened++ > 0 && !resumeFrom;
  let first = true;
  source = new EventSource(`/api/live${resumeFrom ? `?since=${resumeFrom}` : ''}`);
  source.onmessage = (e) => {
    if (e.lastEventId) lastEventId = e.lastEventId;
    try {
      applyPatch(JSON.parse(e.data) as LivePatch);
    } catch {
      // a malformed patch is ignored
    }
    if (first) {
      first = false;
      if (blind) resync();
    }
  };
  source.onerror = () => {
    setConnection({ state: 'reconnecting' });
    // EventSource reconnects by itself and sends Last-Event-ID. When the
    // browser gave up (CLOSED), open a new one after a pause.
    if (source?.readyState === EventSource.CLOSED) {
      source = null;
      setTimeout(connect, 3_000);
      // An EventSource does not say why it was refused. This call does: when the
      // session is over it leads to the sign-in page. Its answer is dropped: the
      // status in it would call the channel live while it is not.
      void api.app().catch(() => undefined);
    }
  };
}

/** Test hook: drop the live channel (e2e "reconnecting then resync"). */
export function dropLive(): void {
  source?.close();
  source = null;
  setConnection({ state: 'reconnecting' });
  setTimeout(connect, 1_500);
}

// ── failed sends survive switching chats (sessionStorage) ───────────────────
const FAILED_KEY = 'inbox:failed-sends';

function persistFailed(pending: Record<string, PendingSend>): void {
  try {
    const failed = Object.values(pending).filter((p) => p.state === 'failed');
    sessionStorage.setItem(FAILED_KEY, JSON.stringify(failed));
  } catch {
    // ignore
  }
}

function restoreFailed(): void {
  try {
    const failed = JSON.parse(sessionStorage.getItem(FAILED_KEY) ?? '[]') as PendingSend[];
    if (failed.length) set({ pending: Object.fromEntries(failed.map((p) => [p.key, p])) });
  } catch {
    // ignore
  }
}

export function clearFailed(): void {
  try {
    sessionStorage.removeItem(FAILED_KEY);
  } catch {
    // ignore
  }
}

if (typeof window !== 'undefined') {
  (window as unknown as { __inboxDropLive?: () => void }).__inboxDropLive = dropLive;
}
