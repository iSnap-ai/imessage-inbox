'use client';
import { useSyncExternalStore } from 'react';
import type { AppInfo, ChatView, LivePatch, LiveStatus, LineView, MessageView } from '@/lib/view';
import { api } from './api';

/**
 * The browser's one state store (spec §4.7), read with useSyncExternalStore.
 * It holds what the server sent: lines, chats, messages, typing, connection.
 * Live patches arrive on one EventSource (/api/live); a reconnecting
 * EventSource resumes with Last-Event-ID, and `resync` refetches.
 *
 * Responses are numbered per kind: a response older than one already applied
 * is dropped, so a slow answer never overwrites a newer one.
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

// ── mutations ───────────────────────────────────────────────────────────────
export function upsertChats(chats: ChatView[]): void {
  if (chats.length === 0) return;
  const next = { ...state.chats };
  for (const c of chats) next[c.id] = c;
  set({ chats: next });
}

export function upsertMessages(messages: MessageView[]): void {
  if (messages.length === 0) return;
  const next = { ...state.messages };
  for (const m of messages) next[m.id] = m;
  set({ messages: next, pending: dropMatchedPending(next) });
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

export function setLines(lines: LineView[]): void {
  set({ lines });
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
      // Expire after 20 s with no `stopped` (inferred).
      if (p.typing) typing[p.chat_id] = { handle: p.handle, until: Date.now() + 20_000 };
      else delete typing[p.chat_id];
      set({ typing });
      break;
    }
    case 'line.status':
      set({ lines: state.lines.some((l) => l.id === p.line.id) ? state.lines.map((l) => (l.id === p.line.id ? p.line : l)) : [...state.lines, p.line] });
      break;
    case 'quota.invalidate':
      set({ quotaVersion: { ...state.quotaVersion, [p.line_id]: (state.quotaVersion[p.line_id] ?? 0) + 1 } });
      break;
    case 'connection':
      set({ connection: p.status });
      break;
    case 'resync':
      void loadApp();
      set({ epoch: state.epoch + 1 });
      break;
  }
}

// ── start-up and the live channel ───────────────────────────────────────────
let source: EventSource | null = null;
let started = false;
/** The last change seq seen: a manual reconnect resumes from it. */
let lastEventId = '';

export async function loadApp(): Promise<void> {
  const req = numbered('app');
  const data = await api.app();
  if (!req.isLatest()) return;
  set({ app: data.app, lines: data.lines, connection: data.status });
}

export function startLive(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  restoreFailed();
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

function connect(): void {
  source = new EventSource(`/api/live${lastEventId ? `?since=${lastEventId}` : ''}`);
  source.onmessage = (e) => {
    if (e.lastEventId) lastEventId = e.lastEventId;
    try {
      applyPatch(JSON.parse(e.data) as LivePatch);
    } catch {
      // a malformed patch is ignored
    }
  };
  source.onerror = () => {
    set({ connection: { state: 'reconnecting' } });
    // EventSource reconnects by itself and sends Last-Event-ID. When the
    // browser gave up (CLOSED), open a new one after a pause.
    if (source?.readyState === EventSource.CLOSED) {
      source = null;
      setTimeout(connect, 3_000);
    }
  };
}

/** Test hook: drop the live channel (e2e "reconnecting then resync"). */
export function dropLive(): void {
  source?.close();
  source = null;
  set({ connection: { state: 'reconnecting' } });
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
