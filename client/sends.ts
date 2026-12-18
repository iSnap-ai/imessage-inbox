'use client';
import { api, ApiFailure, connectionFailure } from './api';
import { liveStore, setPending, stamp, upsertChats, upsertMessages, type PendingSend } from './live';
import { retryAt } from '@/lib/copy/errors';

/**
 * Optimistic, idempotent sends (P-40).
 *
 * - The key is created when the person presses Send and lives with the
 *   bubble. Try again re-posts the same key, so iSnap never sends twice;
 *   Edit, and Send again on a failed message, make a new key.
 * - Sends in one chat go one after another: the next POST starts only after
 *   the previous one resolved.
 * - A 429 keeps the bubble and the key; it is retried by itself once
 *   retryAfter has passed when that is 60 s or less.
 */
const chains = new Map<string, Promise<unknown>>();

export interface Outgoing {
  chatId: string; // the chat, or "new:<line>:<to>" for a new conversation
  lineId: string;
  to: string;
  body: string;
  attachmentIds: string[];
  attachmentNames: string[];
  replyTo: string | null;
  options: Record<string, unknown>;
}

/** A version 4 UUID. `crypto.randomUUID` exists on HTTPS and localhost only, `getRandomValues` on every address. */
export function newKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function send(out: Outgoing, key = newKey()): Promise<{ messageId: string; chatId: string | null } | null> {
  const pending: PendingSend = { ...out, key, state: 'sending', error: null, createdAt: new Date().toISOString() };
  setPending(pending);
  const prev = chains.get(out.chatId) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(() => post(pending));
  chains.set(out.chatId, run);
  return run;
}

async function post(p: PendingSend): Promise<{ messageId: string; chatId: string | null } | null> {
  const existingChat = !p.chatId.startsWith('new:');
  try {
    const since = stamp();
    const res = await api.send({
      key: p.key,
      ...(existingChat ? { chat_id: p.chatId } : { line_id: p.lineId, to: p.to }),
      body: p.body || undefined,
      attachments: p.attachmentIds.length ? p.attachmentIds : undefined,
      reply_to_message_id: p.replyTo ?? undefined,
      ...p.options,
    });
    upsertMessages([res.message], since);
    setPending(null, p.key);
    if (res.chat_id && !liveStore.get().chats[res.chat_id]) {
      const asked = stamp();
      void api
        .chat(res.chat_id)
        .then((c) => upsertChats([c], asked))
        .catch(() => undefined);
    }
    return { messageId: res.message.id, chatId: res.chat_id };
  } catch (err) {
    const error = err instanceof ApiFailure ? err.error : connectionFailure();
    setPending({ ...p, state: 'failed', error });
    const when = retryAt(error);
    if (when?.auto) setTimeout(() => void retry(p.key), Math.max(0, when.at - Date.now()));
    return null;
  }
}

/** Try again: the same key and the same payload. */
export function retry(key: string): Promise<unknown> {
  const p = liveStore.get().pending[key];
  if (!p) return Promise.resolve(null);
  return send(p, p.key);
}

export function discard(key: string): void {
  setPending(null, key);
}

/** Edit: the words return to the composer; a new send will have a new key. */
export function edit(key: string): string {
  const p = liveStore.get().pending[key];
  setPending(null, key);
  return p?.body ?? '';
}
