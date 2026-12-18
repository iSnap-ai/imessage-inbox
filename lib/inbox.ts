import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Runtime } from '@/lib/runtime';
import { BackendError, isBackendError } from '@/lib/backend/errors';
import { AppError } from '@/lib/http';
import { applyRemoteMessage } from '@/lib/events/reducer';
import { messageFromRemote } from '@/lib/events/map';
import { mergeMessage } from '@/lib/events/status';
import type { BusChange } from '@/lib/events/bus';
import { isEmail, isPhone, normalizeHandle } from '@/lib/phone';
import { canMarkRead, lookupFromLine } from '@/lib/gating';
import { keyKind } from '@/lib/env';
import { log } from '@/lib/log';
import type { ChatFilter } from '@/lib/store/queries';
import { FEATURES, type SendRequest, type AppInfo, type CardInput, type ChatView, type LineView, type MessageView, type Page, type QueuePage, type SendInput, type TapbackType } from '@/lib/view';

/**
 * The inbox service: what route handlers call. It combines the local store
 * (reads, unread, names, previews) with the backend (every iSnap call). Rule
 * numbers (P-40) are those of kit/PORTING.md.
 */

// ── app and lines ───────────────────────────────────────────────────────────

export function appInfo(rt: Runtime): AppInfo {
  return {
    mode: rt.env.mode,
    key_kind: rt.env.mode === 'demo' ? 'demo' : keyKind(rt.env.apiKey),
    read_receipts: rt.env.readReceipts,
    max_upload_bytes: rt.env.maxUploadBytes,
    archive_attachments: rt.env.archiveAttachments,
    // This version has every optional feature.
    features: [...FEATURES],
  };
}

export function lines(rt: Runtime): LineView[] {
  return rt.store.lineViews(rt.env.lineIds);
}

function lineOr404(rt: Runtime, id: string): LineView {
  const line = rt.store.lineView(id);
  if (!line || (rt.env.lineIds.length > 0 && !rt.env.lineIds.includes(id))) throw new AppError(404, 'not_found');
  return line;
}

function chatOr404(rt: Runtime, id: string): ChatView {
  const chat = rt.store.chatView(id);
  if (!chat) throw new AppError(404, 'not_found');
  return chat;
}

/** P-32: owned_since (local), and the label (PATCH /v1/lines/{id} metadata). */
export async function updateLine(rt: Runtime, id: string, patch: { owned_since?: string | null; label?: string | null }): Promise<LineView> {
  const line = lineOr404(rt, id);
  if (patch.owned_since !== undefined) {
    // P-32: an RFC 3339 date-time (without an offset it is UTC, not local
    // time) or a date alone (UTC midnight: what the UI sends).
    const text = patch.owned_since ? (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(patch.owned_since) ? `${patch.owned_since}Z` : patch.owned_since) : null;
    // Past the year 9999 in UTC there is no stored form for it (P-62).
    if (text && (Number.isNaN(Date.parse(text)) || new Date(text).toISOString().length !== 24)) throw new AppError(400, 'validation_failed', [{ path: 'owned_since', code: 'invalid_date' }]);
    rt.store.setOwnedSince(id, text ? new Date(text).toISOString() : null);
  }
  if (patch.label !== undefined) {
    const label = patch.label?.trim() || null;
    if (label && label.length > 40) throw new AppError(400, 'validation_failed', [{ path: 'label', code: 'too_long' }]);
    // iSnap merges metadata: a key set to null is removed, a key that is not
    // sent is kept. Only our own key goes out, so nobody else's is rewritten.
    rt.store.savePatchedLine(await rt.backend.patchLineMetadata(id, { inbox_label: label }));
  }
  rt.publish([{ kind: 'line', id: line.id }]);
  return rt.store.lineView(id)!;
}

/** Line queue, with Cancel only on items known to be messages, never reaction entries. */
export async function lineQueue(rt: Runtime, id: string, status?: 'queued' | 'scheduled'): Promise<QueuePage> {
  lineOr404(rt, id);
  const page = await rt.backend.lineQueue(id, { status, limit: 50 });
  const seen = new Set<string>();
  let lookups = 0;
  const items = [];
  for (const item of page.items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    let kind = rt.store.storedMessage(item.id)?.kind ?? null;
    if (!kind && lookups < 10) {
      lookups += 1; // GET /v1/messages/{id} is outside the 60-per-minute budget
      kind = (await rt.backend.getMessage(item.id).catch(() => null))?.kind ?? null;
    }
    items.push({ ...item, cancellable: kind !== null && kind !== 'reaction' });
  }
  return { ...page, items };
}

// ── chats ───────────────────────────────────────────────────────────────────

export function listChats(rt: Runtime, q: { line?: string | null; filter?: ChatFilter; search?: string; cursor?: string | null }): Page<ChatView> {
  const lineIds = q.line ? [q.line] : rt.env.lineIds;
  return rt.store.listChats({ lineIds, filter: q.filter, search: q.search, cursor: q.cursor, limit: 50 });
}

/**
 * Thread history (P-35): the store first. When it runs short and the chat is
 * 1:1, fetch the next remote page with GET /v1/messages?line_id&contact&
 * order=desc&limit=50&cursor, with no kind filter. Groups show only what
 * events placed. If `contact` is refused, fall back to line_id plus a
 * handle match. A person waits for this read: it fails soon, and then what is
 * stored is shown (P-35).
 */
export async function threadPage(rt: Runtime, chatId: string, before: string | null): Promise<{ items: MessageView[]; has_more: boolean }> {
  const chat = chatOr404(rt, chatId);
  let local = rt.store.thread(chatId, { before, limit: 50 });
  const row = rt.store.chatRow(chatId)!;
  if (local.items.length < 50 && !chat.is_group && row.remote_done !== 1) {
    try {
      await fetchRemotePage(rt, chat, typeof row.remote_cursor === 'string' ? row.remote_cursor : null);
      local = rt.store.thread(chatId, { before, limit: 50 });
    } catch (err) {
      log.warn('history page failed', { chat_id: chatId, code: isBackendError(err) ? err.code : 'error' });
    }
  }
  if (!before) void refreshOpenMessages(rt, local.items);
  const done = rt.store.chatRow(chatId)?.remote_done === 1 || chat.is_group;
  return { items: local.items, has_more: local.hasMore || !done };
}

async function fetchRemotePage(rt: Runtime, chat: ChatView, cursor: string | null): Promise<void> {
  const handle = normalizeHandle(chat.contact_handle);
  let page;
  try {
    page = await rt.backend.listMessages({ line_id: chat.line_id, contact: chat.contact_handle, order: 'desc', limit: 50, cursor: cursor ?? undefined }, { interactive: true });
  } catch (err) {
    if (!(isBackendError(err) && err.status === 400)) throw err;
    const all = await rt.backend.listMessages({ line_id: chat.line_id, order: 'desc', limit: 50, cursor: cursor ?? undefined }, { interactive: true });
    page = { ...all, items: all.items.filter((m) => normalizeHandle(m.direction === 'inbound' ? m.from : m.to) === handle) };
  }
  const changes: BusChange[] = [];
  rt.store.tx(() => {
    for (const m of page.items) changes.push(...applyRemoteMessage(rt.store, m));
    rt.store.setRemoteCursor(chat.id, page.next_cursor);
  });
}

/** P-35: on open, re-read outbound messages that are not final (at most 10). */
async function refreshOpenMessages(rt: Runtime, items: MessageView[]): Promise<void> {
  const open = items.filter((m) => m.direction === 'outbound' && ['queued', 'scheduled', 'sent'].includes(m.status)).slice(-10);
  for (const m of open) {
    const fresh = await rt.backend.getMessage(m.id).catch(() => null);
    if (fresh) rt.publish(rt.store.tx(() => applyRemoteMessage(rt.store, fresh)));
  }
}

const lastMarkRead = new Map<string, { at: number; newest: string | null }>();

/**
 * P-36. Opening a chat clears the local unread count. In `open` mode it also
 * sends read receipts with POST /v1/chats/{chat_id}/read: at most once per
 * open, never on hover or preview, and a repeat within 10 s is dropped (the
 * call is not idempotent) unless a new message arrived since: a message that
 * arrives while its thread is open is read there too. `manual` mode sends
 * receipts only from the button.
 */
export async function openChat(rt: Runtime, chatId: string, opts: { manual?: boolean } = {}): Promise<{ marked: boolean; refused: string | null; here_only: boolean }> {
  const chat = chatOr404(rt, chatId);
  const line = lineOr404(rt, chat.line_id);
  const hadUnread = chat.unread > 0;
  if (hadUnread) {
    rt.store.clearUnread(chatId, new Date().toISOString());
    rt.publish([{ kind: 'chat', id: chatId }, { kind: 'line', id: line.id }]);
  }
  const wantsReceipts = opts.manual || (rt.env.readReceipts === 'open' && hadUnread);
  if (!wantsReceipts) return { marked: false, refused: null, here_only: false };
  const gate = canMarkRead({ line, chat });
  if (!gate.allowed) return { marked: false, refused: null, here_only: false };
  const newest = rt.store.newestInboundId(chatId);
  const last = lastMarkRead.get(chatId);
  if (last && last.newest === newest && Date.now() - last.at < 10_000) return { marked: false, refused: null, here_only: false };
  lastMarkRead.set(chatId, { at: Date.now(), newest });
  try {
    await rt.backend.markRead(chatId);
    return { marked: true, refused: null, here_only: gate.notes.length > 0 };
  } catch (err) {
    if (isBackendError(err) && err.status === 422) return { marked: false, refused: err.code, here_only: false };
    throw err;
  }
}

export function markUnread(rt: Runtime, chatId: string): ChatView {
  chatOr404(rt, chatId);
  rt.store.markUnread(chatId);
  rt.publish([{ kind: 'chat', id: chatId }]);
  return rt.store.chatView(chatId)!;
}

const lastTypingStart = new Map<string, number>();

/** P-37. At most one start per chat per 10 s: each call counts against the 100-per-minute limit. */
export async function typing(rt: Runtime, chatId: string, on: boolean): Promise<{ sent: boolean }> {
  chatOr404(rt, chatId);
  if (!on) {
    lastTypingStart.delete(chatId);
    await rt.backend.typingStop(chatId);
    return { sent: true };
  }
  if (Date.now() - (lastTypingStart.get(chatId) ?? 0) < 10_000) return { sent: false };
  lastTypingStart.set(chatId, Date.now());
  await rt.backend.typingStart(chatId);
  return { sent: true };
}

// ── sends ───────────────────────────────────────────────────────────────────

export type { SendRequest };

const chains = new Map<string, Promise<unknown>>();

/** Sends in one chat go one after another: two requests at once can be accepted in either order. */
function serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  chains.set(key, next);
  void next.finally(() => chains.get(key) === next && chains.delete(key)).catch(() => undefined);
  return next;
}

export async function send(rt: Runtime, req: SendRequest): Promise<{ message: MessageView; chat_id: string | null }> {
  if (!req.key || !/^[A-Za-z0-9_-]{8,128}$/.test(req.key)) throw new AppError(400, 'validation_failed', [{ path: 'key', code: 'invalid' }]);
  const chat = req.chat_id ? chatOr404(rt, req.chat_id) : null;
  const lineId = chat?.line_id ?? req.line_id;
  if (!lineId) throw new AppError(400, 'validation_failed', [{ path: 'line_id', code: 'required' }]);
  lineOr404(rt, lineId);
  if (chat?.is_group) throw new AppError(422, 'group_read_only');
  const rawTo = chat?.contact_handle ?? req.to ?? '';
  // iSnap sends only to phone numbers: an email is a 400 bad_request.
  if (!rawTo || isEmail(rawTo) || !isPhone(rawTo)) throw new AppError(400, 'bad_request');
  const to = normalizeHandle(rawTo);
  const body = req.body ?? '';
  if (body.length > 5000) throw new AppError(400, 'validation_failed', [{ path: 'body', code: 'too_big' }]);
  const attachments = req.attachments ?? [];
  if (!body.trim() && attachments.length === 0) throw new AppError(400, 'validation_failed', [{ path: 'body', code: 'required' }]);
  if (attachments.length > 1) throw new AppError(400, 'validation_failed', [{ path: 'attachments', code: 'one_file_per_message' }]);

  const input: SendInput = {
    line_id: lineId,
    to,
    body: body || undefined,
    attachments: attachments.length ? attachments : undefined,
    reply_to_message_id: req.reply_to_message_id,
    effect: req.effect,
    use_typing_indicator: req.use_typing_indicator,
    ignore_quiet_hours: req.ignore_quiet_hours,
    priority: req.priority,
    cancel_on_reply: req.cancel_on_reply,
    contact_origin: req.contact_origin,
  };
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  // The key is reused only for an identical payload.
  const { sameBody, retry: isRetry, firstAt } = rt.store.recordPendingSend(req.key, lineId, to, hash);
  if (!sameBody) throw new AppError(409, 'idempotency_conflict');

  return serialize(`${lineId}:${to}`, async () => {
    try {
      const remote = await rt.backend.send(input, req.key, { inbox_send_id: req.key });
      return accept(rt, remote, chat?.id ?? null, req.key);
    } catch (err) {
      rt.store.settlePendingSend(req.key, 'failed', null);
      // A retry refused for these codes may have gone the first time: look before saying it failed.
      if (isRetry && isBackendError(err) && ['line_not_active', 'line_suspended', 'trial_needs_inbound'].includes(err.code)) {
        const found = await findBySendId(rt, lineId, to, req.key, Date.parse(firstAt)).catch(() => null);
        if (found) return accept(rt, found, chat?.id ?? null, req.key);
      }
      throw err;
    }
  });
}

function accept(rt: Runtime, remote: Parameters<typeof messageFromRemote>[0], chatId: string | null, key: string): { message: MessageView; chat_id: string | null } {
  const view = messageFromRemote(remote, chatId);
  // Events may have arrived before the 202 (matched by metadata.inbox_send_id); the 202 adds queue_info.
  const prev = rt.store.storedMessage(view.id);
  const merged = mergeMessage(prev, { ...view, inbox_send_id: view.inbox_send_id ?? key });
  rt.store.tx(() => {
    rt.store.putMessage(merged);
    rt.store.settlePendingSend(key, 'accepted', merged.id);
    const cid = chatId ?? rt.store.chatIdFor(merged.line_id, merged.to);
    if (cid) rt.store.bumpChat(cid, merged.created_at, merged.service);
  });
  const cid = chatId ?? rt.store.chatIdFor(merged.line_id, merged.to);
  rt.publish([{ kind: 'message', id: merged.id }, ...(cid ? [{ kind: 'chat' as const, id: cid }] : []), { kind: 'quota', id: merged.line_id }]);
  if (!cid) void findNewChat(rt, merged.line_id, merged.to, Date.parse(merged.created_at));
  return { message: rt.store.messageView(merged.id) ?? merged, chat_id: cid };
}

/** P-42: the message of an earlier attempt, from 60 s before the first attempt with the key. */
async function findBySendId(rt: Runtime, lineId: string, to: string, key: string, sentAt: number) {
  const page = await rt.backend.listMessages({ line_id: lineId, contact: to, since: new Date(sentAt - 60_000).toISOString(), limit: 50 });
  return page.items.find((m) => m.metadata?.inbox_send_id === key) ?? null;
}

/**
 * P-44. The 202 of a first message has no chat_id. Find the chat with
 * GET /v1/chats?line_id&since=acceptance − 60 s, matching contact_handle:
 * up to 3 tries, 2 s apart; after that the next chat event places it.
 */
export async function findNewChat(rt: Runtime, lineId: string, to: string, acceptedAt: number): Promise<string | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 2_000));
    const existing = rt.store.chatIdFor(lineId, to);
    if (existing) return existing;
    const page = await rt.backend.listChats({ line_id: lineId, since: new Date(acceptedAt - 60_000).toISOString(), limit: 50 }).catch(() => null);
    const chat = page?.items.find((c) => normalizeHandle(c.contact_handle) === normalizeHandle(to));
    if (chat) {
      rt.store.upsertChat(chat);
      rt.publish([{ kind: 'chat', id: chat.id }]);
      return chat.id;
    }
  }
  return null;
}

/**
 * P-46. Cancel a queued or held message. On 409 too_late_to_cancel, re-read:
 * when it reads `cancelled`, an earlier call (or an SDK retry) cancelled it.
 * A re-read that fails says nothing new: the answer stays the 409.
 */
export async function cancelMessage(rt: Runtime, id: string): Promise<MessageView> {
  let remote;
  try {
    remote = await rt.backend.cancel(id);
  } catch (err) {
    if (!(isBackendError(err) && err.code === 'too_late_to_cancel')) throw err;
    const fresh = await rt.backend.getMessage(id).catch(() => null);
    if (!fresh || fresh.status !== 'cancelled') {
      if (fresh) rt.publish(rt.store.tx(() => applyRemoteMessage(rt.store, fresh)));
      throw err;
    }
    remote = fresh;
  }
  rt.publish(rt.store.tx(() => applyRemoteMessage(rt.store, remote)));
  return rt.store.messageView(id)!;
}

export async function refreshMessage(rt: Runtime, id: string): Promise<MessageView | null> {
  const fresh = await rt.backend.getMessage(id);
  if (!fresh) return rt.store.messageView(id); // a 404 after 72 h is normal retention
  rt.publish(rt.store.tx(() => applyRemoteMessage(rt.store, fresh)));
  return rt.store.messageView(id);
}

/** P-46. Each action has a new idempotency key: keys are shared with sends on the line. */
export async function react(rt: Runtime, messageId: string, type: TapbackType | null): Promise<{ removed?: boolean }> {
  const key = randomUUID();
  if (type === null) return rt.backend.removeReaction(messageId, key);
  await rt.backend.addReaction(messageId, type, key);
  return {};
}

// ── lookup, files, cards, search ────────────────────────────────────────────

/** P-46. from_line_id only when the line's own device can check (BYOD lookup_probe active, or not BYOD). */
export async function lookup(rt: Runtime, handle: string, lineId?: string) {
  if (!handle || handle.length > 320) throw new AppError(400, 'validation_failed', [{ path: 'handle', code: 'invalid' }]);
  const line = lineId ? rt.store.lineView(lineId) : null;
  return rt.backend.lookup(normalizeHandle(handle), line && lookupFromLine(line) ? line.id : undefined);
}

const EXT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
  mp4: 'video/mp4', mov: 'video/quicktime', m4a: 'audio/mp4', mp3: 'audio/mpeg', caf: 'audio/x-caf', webm: 'audio/webm', ogg: 'audio/ogg',
  pdf: 'application/pdf', vcf: 'text/vcard', txt: 'text/plain',
};

/** P-33: validation before upload: name 1-255, type 1-100, size from the bytes, audio ≤ 52,428,800. */
export async function upload(rt: Runtime, file: File): Promise<{ attachmentId: string; warnings: string[] }> {
  const filename = file.name.trim();
  if (filename.length < 1 || filename.length > 255) throw new AppError(400, 'validation_failed', [{ path: 'filename', code: 'length' }]);
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const contentType = (file.type || EXT_TYPES[ext] || 'application/octet-stream').slice(0, 100);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) throw new AppError(400, 'validation_failed', [{ path: 'file', code: 'empty' }]);
  if (bytes.length > rt.env.maxUploadBytes) throw new AppError(413, 'file_too_large');
  if (contentType.startsWith('audio/') && bytes.length > 52_428_800) throw new AppError(413, 'audio_too_large');
  return rt.backend.upload({ filename, contentType }, bytes, randomUUID());
}

export async function openFile(rt: Runtime, id: string) {
  const archived = rt.store.archivedFile(id);
  if (archived) {
    const bytes = await readFile(archived.path);
    return {
      body: new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new Uint8Array(bytes)), c.close()) }),
      contentType: archived.content_type,
      filename: archived.filename,
      size: bytes.length,
    };
  }
  return rt.backend.openFile(id);
}

export async function shareCard(rt: Runtime, chatId: string, card: CardInput, key: string) {
  const chat = chatOr404(rt, chatId);
  if (chat.is_group || !isPhone(chat.contact_handle)) throw new AppError(422, 'unsupported_handle');
  if (!card.first_name?.trim() || !(card.phone_numbers?.length || card.emails?.length || card.organization?.trim())) {
    throw new AppError(400, 'validation_failed', [{ path: 'first_name', code: 'needs_one_of_phone_email_organization' }]);
  }
  return rt.backend.shareContactCard(chatId, card, key);
}

/** P-32: local search over stored bodies only. Terms come in a POST body, never a URL. */
export function search(rt: Runtime, terms: string): MessageView[] {
  const t = terms.trim();
  if (t.length < 2) return [];
  return rt.store.search(t.slice(0, 200));
}

export function chatOrThrow(rt: Runtime, id: string): ChatView {
  return chatOr404(rt, id);
}

export { BackendError };

/** Demo reset: forget the per-chat throttles (mark-read repeats, typing starts). */
export function resetInboxState(): void {
  lastMarkRead.clear();
  lastTypingStart.clear();
}
