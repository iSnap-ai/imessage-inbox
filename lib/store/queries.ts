import 'server-only';
import type { DB } from './db';
import type { RemoteChat, RemoteLine } from '@/lib/backend/types';
import type {
  AttentionEntry,
  CapabilityState,
  ChatHealth,
  ChatView,
  LineHealthView,
  LineView,
  MessageView,
  Page,
  ReactionView,
  Service,
} from '@/lib/view';
import { attentionEntry, pendingVariant } from '@/lib/events/map';
import { normalizeHandle } from '@/lib/phone';
import { stamp } from '@/lib/timestamps';

/**
 * Every read and write of the local store. Methods are synchronous
 * (better-sqlite3), so a whole event can be applied inside one transaction
 * together with its `events_seen` row (P-47 step 7).
 */

type Row = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const json = <T>(v: unknown): T | null => (typeof v === 'string' && v ? (JSON.parse(v) as T) : null);

/** A LIKE pattern for "contains this text", used with ESCAPE '\\': %, _ and \\ in a search are ordinary characters. */
const like = (text: string): string => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * The view's ChatHealth out of a chat's health, as iSnap sends it or as a row
 * holds it. iSnap's object also has `rule` and can gain fields; a served chat
 * has only the fields of its schema (kit/PORTING.md P-6 and P-63).
 */
const chatHealth = (h: RemoteChat['health']): ChatHealth | null =>
  h
    ? {
        status: h.status as ChatHealth['status'],
        reason: h.reason,
        unanswered_outbound: h.unanswered_outbound,
        last_inbound_at: stamp(h.last_inbound_at),
        last_outbound_at: stamp(h.last_outbound_at),
      }
    : null;

const CHANGE_LOG_MAX = 10_000;
/** The most changes a resume replays (P-28). */
const RESUME_MAX = 2_000;

export type ChatFilter = 'all' | 'unread' | 'health';

export interface ChatListQuery {
  lineIds?: string[]; // limit to these lines (ISNAP_LINE_IDS, or the selected line)
  filter?: ChatFilter;
  search?: string; // local search by name or number
  cursor?: string | null; // keyset: base64 of "last_message_at|id"
  limit?: number;
}

export function encodeCursor(at: string, id: string): string {
  return Buffer.from(`${at}|${id}`).toString('base64url');
}

function decodeCursor(cursor: string | null | undefined): { at: string; id: string } | null {
  if (!cursor) return null;
  try {
    const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
    return at && id ? { at, id } : null;
  } catch {
    return null; // a malformed cursor restarts at page 1
  }
}

/** Milliseconds since the epoch. Tests and the kit vectors pass a fixed clock. */
export type Clock = () => number;

export class Store {
  constructor(
    readonly db: DB,
    readonly now: Clock = Date.now,
  ) {}

  /** The clock as a stored timestamp: UTC with milliseconds, like 2026-12-01T10:00:00.000Z. */
  iso(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString();
  }

  tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  // ── sync_state ────────────────────────────────────────────────────────────
  getState(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM sync_state WHERE key = ?').get(key) as Row | undefined;
    return str(row?.value);
  }

  setState(key: string, value: string | null): void {
    this.db.prepare('INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  // ── events_seen and inbox_events ──────────────────────────────────────────
  isSeen(eventId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM events_seen WHERE event_id = ?').get(eventId));
  }

  /** Inserts the event id. Returns false when it was already there (a duplicate). */
  markSeen(eventId: string, eventType: string, receivedAt: string): boolean {
    const now = this.iso();
    const result = this.db
      .prepare('INSERT OR IGNORE INTO events_seen (event_id, event_type, received_at, processed_at) VALUES (?, ?, ?, ?)')
      .run(eventId, eventType, receivedAt, now);
    return result.changes === 1;
  }

  trimSeen(olderThanIso: string): number {
    return this.db.prepare('DELETE FROM events_seen WHERE processed_at < ?').run(olderThanIso).changes;
  }

  putInboxEvent(eventId: string, body: string): void {
    this.db
      .prepare('INSERT OR IGNORE INTO inbox_events (event_id, body, received_at) VALUES (?, ?, ?)')
      .run(eventId, body, this.iso());
  }

  /**
   * The stored bodies to run now, oldest first: all but those that wait for a
   * message of ours still queued or scheduled. However that message changed (a
   * read, a cancel, a failure) or went, its event runs (P-49).
   */
  inboxEvents(): { event_id: string; body: string }[] {
    return this.db
      .prepare(
        `SELECT e.event_id, e.body FROM inbox_events e LEFT JOIN messages m ON m.id = e.deferred_for
         WHERE m.id IS NULL OR m.status NOT IN ('queued', 'scheduled') ORDER BY e.received_at`,
      )
      .all() as { event_id: string; body: string }[];
  }

  deleteInboxEvent(eventId: string): void {
    this.db.prepare('DELETE FROM inbox_events WHERE event_id = ?').run(eventId);
  }

  /** Keeps an event for later: until `messageId` is sent, or (null) for the next 60 s job. */
  keepEvent(eventId: string, body: string, messageId: string | null): void {
    this.db
      .prepare(
        `INSERT INTO inbox_events (event_id, body, received_at, deferred_for) VALUES (?, ?, ?, ?)
         ON CONFLICT(event_id) DO UPDATE SET deferred_for = excluded.deferred_for`,
      )
      .run(eventId, body, this.iso(), messageId);
  }

  eventsWaitingFor(messageId: string): { event_id: string; body: string }[] {
    return this.db.prepare('SELECT event_id, body FROM inbox_events WHERE deferred_for = ? ORDER BY received_at').all(messageId) as { event_id: string; body: string }[];
  }

  // ── change_log ────────────────────────────────────────────────────────────
  appendChange(kind: string, entityId: string): number {
    const result = this.db
      .prepare('INSERT INTO change_log (kind, entity_id, at) VALUES (?, ?, ?)')
      .run(kind, entityId, this.iso());
    const seq = Number(result.lastInsertRowid);
    if (seq % 500 === 0) this.db.prepare('DELETE FROM change_log WHERE seq <= ?').run(seq - CHANGE_LOG_MAX);
    return seq;
  }

  /**
   * The changes after a resume point, oldest first; `resync` when they cannot
   * be told (P-28): the log no longer holds them, they are more than 2,000, or
   * the point is past the end, so it belongs to another database.
   */
  changesSince(seq: number): { seq: number; kind: string; entity_id: string }[] | 'resync' {
    const { min, max } = this.db.prepare('SELECT MIN(seq) AS min, MAX(seq) AS max FROM change_log').get() as { min: number | null; max: number | null };
    if (seq > (max ?? 0) || (min !== null && seq < min - 1)) return 'resync';
    const rows = this.db.prepare('SELECT seq, kind, entity_id FROM change_log WHERE seq > ? ORDER BY seq LIMIT ?').all(seq, RESUME_MAX + 1) as { seq: number; kind: string; entity_id: string }[];
    return rows.length > RESUME_MAX ? 'resync' : rows;
  }

  /**
   * Empties every table (the demo reset, P-61). SQLite keeps the AUTOINCREMENT
   * counter of change_log in sqlite_sequence, so the next seq follows the last.
   */
  clearAll(): void {
    const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
    this.tx(() => {
      for (const { name } of tables) this.db.prepare(`DELETE FROM "${name}"`).run();
    });
  }

  lastSeq(): number {
    const row = this.db.prepare('SELECT MAX(seq) AS max FROM change_log').get() as Row;
    return num(row.max) ?? 0;
  }

  // ── lines ─────────────────────────────────────────────────────────────────
  /**
   * Saves a listMine() result. Lines missing from it stay known, with in_list = 0.
   *
   * The list is the truth for a line's protection: it replaces the state a
   * line.protection_changed left, whose follow-up may have been missed (P-38).
   * A list without the key changes nothing: the state stays, whatever gave it.
   * `marks` is what protectionMarks() gave before the list was read: a line
   * whose mark moved since got its event meanwhile, and that state stays.
   */
  saveLineList(lines: RemoteLine[], marks?: Map<string, string | null>): string[] {
    const now = this.iso();
    const ids = new Set(lines.map((l) => l.id));
    const changed: string[] = [];
    const current = this.protectionMarks();
    for (const listed of lines) {
      const line: RemoteLine = { ...listed, protection: listed.protection ?? this.remoteLine(listed.id)?.protection ?? null };
      this.db
        .prepare(
          `INSERT INTO lines (id, data, in_list, first_seen_at) VALUES (?, ?, 1, ?)
           ON CONFLICT(id) DO UPDATE SET data = excluded.data, in_list = 1, left_list_at = NULL`,
        )
        .run(line.id, JSON.stringify(line), now);
      const moved = marks !== undefined && (marks.get(line.id) ?? null) !== (current.get(line.id) ?? null);
      if (listed.protection && !moved) this.db.prepare('UPDATE lines SET protection = NULL WHERE id = ?').run(line.id);
      changed.push(line.id);
    }
    const left = this.db.prepare('SELECT id FROM lines WHERE in_list = 1').all() as { id: string }[];
    for (const { id } of left) {
      if (ids.has(id)) continue;
      this.db.prepare('UPDATE lines SET in_list = 0, left_list_at = ? WHERE id = ?').run(now, id);
      changed.push(id);
    }
    return changed;
  }

  remoteLine(id: string): RemoteLine | null {
    const row = this.db.prepare('SELECT data FROM lines WHERE id = ?').get(id) as Row | undefined;
    return json<RemoteLine>(row?.data);
  }

  /** The changed_at of the last protection event applied to each line. */
  protectionMarks(): Map<string, string | null> {
    const rows = this.db.prepare('SELECT id, protection_changed_at FROM lines').all() as Row[];
    return new Map(rows.map((r) => [String(r.id), str(r.protection_changed_at)]));
  }

  /**
   * Saves the answer of PATCH /v1/lines/{id}. Only the two line reads carry
   * health_score, and protection is optional: what the answer leaves out
   * keeps its stored value (P-32).
   */
  savePatchedLine(line: RemoteLine): void {
    const stored = this.remoteLine(line.id);
    const merged: RemoteLine = { ...line, health_score: line.health_score ?? stored?.health_score ?? null, protection: line.protection ?? stored?.protection ?? null };
    this.db.prepare('UPDATE lines SET data = ? WHERE id = ?').run(JSON.stringify(merged), line.id);
  }

  knownLineIds(): Set<string> {
    const rows = this.db.prepare('SELECT id FROM lines').all() as { id: string }[];
    return new Set(rows.map((r) => r.id));
  }

  isKnownLine(id: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM lines WHERE id = ?').get(id));
  }

  lineOwnedSince(id: string): string | null {
    const row = this.db.prepare('SELECT owned_since FROM lines WHERE id = ?').get(id) as Row | undefined;
    return str(row?.owned_since);
  }

  setOwnedSince(id: string, iso: string | null): void {
    this.db.prepare('UPDATE lines SET owned_since = ? WHERE id = ?').run(iso, id);
  }

  setLineEvent(id: string, eventType: string, at: string): void {
    this.db.prepare('UPDATE lines SET last_event = ?, last_event_at = ? WHERE id = ?').run(eventType, at, id);
  }

  setLineCapabilities(id: string, caps: Record<string, CapabilityState> | null): void {
    this.db.prepare('UPDATE lines SET capabilities = ? WHERE id = ?').run(caps ? JSON.stringify(caps) : null, id);
  }

  setAppleIdFlagged(id: string, flagged: boolean): void {
    this.db.prepare('UPDATE lines SET apple_id_flagged = ? WHERE id = ?').run(flagged ? 1 : 0, id);
  }

  /** What line events and health reads left on a line, as text: it changes when either writes. */
  lineHealthMark(id: string): string {
    return JSON.stringify(this.db.prepare('SELECT last_event, last_event_at, apple_id_flagged, capabilities FROM lines WHERE id = ?').get(id) ?? null);
  }

  /** The line's last event says it cannot send or receive as it should. */
  lineHasProblem(id: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM lines WHERE id = ? AND last_event IN ('line.offline', 'line.degraded', 'line.disconnected')").get(id));
  }

  /**
   * Saves a successful read of a line's health (P-38), the truth for what it
   * holds. `active` ends what an earlier offline, degraded or disconnected
   * event left: the line.connected that would do it can be missed. For a BYOD
   * line it also has the device features and the Apple ID flag, which no
   * event says was cleared.
   */
  saveLineHealth(id: string, health: Exclude<LineHealthView, { kind: 'not_exposed' }>): void {
    if (health.kind === 'byod') {
      this.setLineCapabilities(id, health.runtime_capabilities);
      this.setAppleIdFlagged(id, health.apple_id_flagged);
    }
    if (health.state === 'degraded' || health.state === 'offline') this.setLineEvent(id, `line.${health.state}`, this.iso());
    else if (health.state === 'active') this.db.prepare("UPDATE lines SET last_event = NULL, last_event_at = NULL WHERE id = ? AND last_event <> 'line.connected'").run(id);
  }

  setLineEnded(id: string, at: string): void {
    this.db.prepare('UPDATE lines SET ended_at = ? WHERE id = ?').run(at, id);
  }

  /** Applied only when `changed_at` is later than the last one applied. */
  setLineProtection(id: string, protection: unknown, changedAt: string): boolean {
    const row = this.db.prepare('SELECT protection_changed_at FROM lines WHERE id = ?').get(id) as Row | undefined;
    const last = str(row?.protection_changed_at);
    if (last && last >= changedAt) return false;
    this.db
      .prepare('UPDATE lines SET protection = ?, protection_changed_at = ? WHERE id = ?')
      .run(JSON.stringify(protection), changedAt, id);
    return true;
  }

  /** Applied only when `changed_at` is later than the last one applied. */
  setLinePhone(id: string, phone: string, changedAt: string): boolean {
    const row = this.db.prepare('SELECT data, phone_changed_at FROM lines WHERE id = ?').get(id) as Row | undefined;
    if (!row) return false;
    const last = str(row.phone_changed_at);
    if (last && last >= changedAt) return false;
    const data = json<RemoteLine>(row.data);
    if (data) data.phone_number = phone;
    this.db
      .prepare('UPDATE lines SET data = ?, phone_changed_at = ? WHERE id = ?')
      .run(JSON.stringify(data), changedAt, id);
    return true;
  }

  updateLineData(id: string, patch: Partial<RemoteLine>): void {
    const row = this.db.prepare('SELECT data FROM lines WHERE id = ?').get(id) as Row | undefined;
    const data = json<RemoteLine>(row?.data);
    if (!data) return;
    this.db.prepare('UPDATE lines SET data = ? WHERE id = ?').run(JSON.stringify({ ...data, ...patch }), id);
  }

  replaceAttention(entries: AttentionEntry[]): void {
    this.db.prepare('DELETE FROM attention').run();
    for (const entry of entries) {
      this.db.prepare('INSERT OR REPLACE INTO attention (line_id, data) VALUES (?, ?)').run(entry.line_id, JSON.stringify(attentionEntry(entry)));
    }
  }

  attention(): AttentionEntry[] {
    const rows = this.db.prepare('SELECT data FROM attention').all() as Row[];
    // A row written by an earlier version can hold more fields.
    return rows.map((r) => json<AttentionEntry>(r.data)).filter((e): e is AttentionEntry => e !== null).map(attentionEntry);
  }

  lineView(id: string): LineView | null {
    const row = this.db.prepare('SELECT * FROM lines WHERE id = ?').get(id) as Row | undefined;
    return row ? this.toLineView(row) : null;
  }

  lineViews(onlyIds?: string[]): LineView[] {
    const rows = this.db.prepare("SELECT * FROM lines ORDER BY json_extract(data, '$.created_at'), id").all() as Row[];
    return rows
      .filter((r) => !onlyIds || onlyIds.length === 0 || onlyIds.includes(String(r.id)))
      .map((r) => this.toLineView(r));
  }

  private toLineView(row: Row): LineView {
    const data = json<RemoteLine>(row.data) as RemoteLine;
    const attentionIds = new Set(this.attention().map((a) => a.line_id));
    const unread = this.db.prepare('SELECT COALESCE(SUM(unread), 0) AS n FROM chats WHERE line_id = ?').get(row.id) as Row;
    const label = data.metadata && typeof data.metadata.inbox_label === 'string' ? data.metadata.inbox_label : null;
    const protection = json<{ state?: string; reason?: string | null; still_sending?: string | null }>(row.protection) ?? data.protection ?? null;
    const capabilities = Array.isArray(data.capabilities) ? data.capabilities.filter((c): c is string => typeof c === 'string') : [];
    return {
      id: data.id,
      phone_number: data.phone_number ?? '',
      billing_tier: data.billing_tier,
      byod: Boolean(data.byod),
      shared: Boolean(data.shared),
      test_line: Boolean(data.test_line),
      inbound_only: Boolean(data.inbound_only),
      capabilities,
      status: data.status,
      cancel_at: stamp(data.cancel_at),
      pending_variant: pendingVariant(data.pending_variant),
      label,
      health_score: data.health_score
        ? {
            score: data.health_score.score ?? null,
            band: data.health_score.band ?? 'unknown',
            top_factors: (data.health_score.top_factors ?? []).map((f) => ({ id: f.id, label: f.label })),
          }
        : null,
      protection: protection?.state
        ? {
            state: protection.state,
            reason: protection.reason ?? null,
            still_sending: protection.still_sending ?? null,
            // A state from the list has no changed_at: the column is the last event's.
            changed_at: row.protection ? str(row.protection_changed_at) : null,
          }
        : null,
      in_list: row.in_list === 1,
      ended: Boolean(row.ended_at),
      owned_since: str(row.owned_since),
      apple_id_flagged: row.apple_id_flagged === 1,
      last_line_event: str(row.last_event),
      runtime_capabilities: json<Record<string, CapabilityState>>(row.capabilities),
      in_attention: attentionIds.has(String(row.id)),
      unread: num(unread.n) ?? 0,
    };
  }

  // ── contacts ──────────────────────────────────────────────────────────────
  setContactName(lineId: string, handle: string, name: string): void {
    this.db
      .prepare(
        `INSERT INTO contacts (line_id, handle_norm, contact_name, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(line_id, handle_norm) DO UPDATE SET contact_name = excluded.contact_name, updated_at = excluded.updated_at`,
      )
      .run(lineId, normalizeHandle(handle), name, this.iso());
  }

  contactName(lineId: string, handle: string): string | null {
    const row = this.db
      .prepare('SELECT contact_name FROM contacts WHERE line_id = ? AND handle_norm = ?')
      .get(lineId, normalizeHandle(handle)) as Row | undefined;
    return str(row?.contact_name);
  }

  // ── chats ─────────────────────────────────────────────────────────────────
  /**
   * Saves the remote fields of a chat and keeps the local ones. A chat known
   * to be 1:1 gets a chat_keys row; a group never does (P-51).
   */
  upsertChat(chat: RemoteChat): void {
    const handleNorm = normalizeHandle(chat.contact_handle);
    const health = chatHealth(chat.health);
    const isGroup = chat.is_group === undefined ? null : chat.is_group ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO chats (id, line_id, contact_handle, handle_norm, is_group, member_count, outbound_number, last_message_at, health)
         VALUES (@id, @line_id, @contact_handle, @handle_norm, @is_group, @member_count, @outbound_number, @last_message_at, @health)
         ON CONFLICT(id) DO UPDATE SET
           contact_handle = excluded.contact_handle, handle_norm = excluded.handle_norm,
           is_group = COALESCE(excluded.is_group, chats.is_group), member_count = excluded.member_count,
           outbound_number = excluded.outbound_number,
           last_message_at = MAX(chats.last_message_at, excluded.last_message_at),
           health = excluded.health`,
      )
      .run({
        id: chat.id,
        line_id: chat.line_id,
        contact_handle: chat.contact_handle,
        handle_norm: handleNorm,
        is_group: isGroup,
        member_count: chat.member_count ?? null,
        outbound_number: chat.outbound_number ?? null,
        last_message_at: stamp(chat.last_message_at),
        health: health ? JSON.stringify(health) : null,
      });
    if (isGroup !== 1) this.setChatKey(chat.line_id, handleNorm, chat.id);
  }

  setChatKey(lineId: string, handleNorm: string, chatId: string): void {
    this.db
      .prepare('INSERT INTO chat_keys (line_id, handle_norm, chat_id) VALUES (?, ?, ?) ON CONFLICT(line_id, handle_norm) DO UPDATE SET chat_id = excluded.chat_id')
      .run(lineId, handleNorm, chatId);
  }

  chatIdFor(lineId: string, handle: string): string | null {
    const row = this.db
      .prepare('SELECT chat_id FROM chat_keys WHERE line_id = ? AND handle_norm = ?')
      .get(lineId, normalizeHandle(handle)) as Row | undefined;
    return str(row?.chat_id);
  }

  hasChat(id: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM chats WHERE id = ?').get(id));
  }

  chatRow(id: string): Row | null {
    return (this.db.prepare('SELECT * FROM chats WHERE id = ?').get(id) as Row | undefined) ?? null;
  }

  bumpChat(chatId: string, at: string, service?: Service): void {
    this.db
      .prepare('UPDATE chats SET last_message_at = MAX(last_message_at, ?), last_service = COALESCE(?, last_service) WHERE id = ?')
      .run(at, service ?? null, chatId);
  }

  incUnread(chatId: string): void {
    this.db.prepare('UPDATE chats SET unread = unread + 1 WHERE id = ?').run(chatId);
  }

  clearUnread(chatId: string, at: string): void {
    this.db.prepare('UPDATE chats SET unread = 0, last_read_at = ? WHERE id = ?').run(at, chatId);
  }

  /** "Mark unread" is local only (P-36). */
  markUnread(chatId: string): void {
    this.db.prepare('UPDATE chats SET unread = MAX(unread, 1) WHERE id = ?').run(chatId);
  }

  unread(chatId: string): number {
    const row = this.db.prepare('SELECT unread FROM chats WHERE id = ?').get(chatId) as Row | undefined;
    return num(row?.unread) ?? 0;
  }

  setRemoteCursor(chatId: string, cursor: string | null): void {
    this.db.prepare('UPDATE chats SET remote_cursor = ?, remote_done = ? WHERE id = ?').run(cursor, cursor ? 0 : 1, chatId);
  }

  setBindingReleased(lineId: string, handle: string, at: string): string | null {
    const chatId = this.chatIdFor(lineId, handle);
    if (chatId) this.db.prepare('UPDATE chats SET binding_released_at = ? WHERE id = ?').run(at, chatId);
    return chatId;
  }

  chatView(id: string): ChatView | null {
    const row = this.chatRow(id);
    return row ? this.toChatView(row) : null;
  }

  listChats(q: ChatListQuery): Page<ChatView> {
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 100);
    const where: string[] = [];
    const params: Record<string, unknown> = { limit: limit + 1 };
    if (q.lineIds && q.lineIds.length > 0) {
      where.push(`c.line_id IN (${q.lineIds.map((_, i) => `@line${i}`).join(', ')})`);
      q.lineIds.forEach((id, i) => (params[`line${i}`] = id));
    }
    if (q.filter === 'unread') where.push('c.unread > 0');
    if (q.filter === 'health') where.push(`json_extract(c.health, '$.status') IN ('at_risk', 'critical', 'opted_out')`);
    if (q.search && q.search.trim()) {
      // LIKE folds A to Z only, so a name in another alphabet is tried as typed too.
      const typed = q.search.trim();
      const term = typed.toLowerCase();
      const by = ["ct.contact_name LIKE @typed ESCAPE '\\'", "ct.contact_name LIKE @term ESCAPE '\\'"];
      Object.assign(params, { typed: like(typed), term: like(term) });
      // With a letter or an @ it can be an email, which is compared as it is written; else a number, whatever its signs.
      const handle = /[a-z@]/i.test(typed) ? term.replace(/\s/g, '') : typed.replace(/[^\d+]/g, '');
      // Nothing left for the handle (李, Жанна): names only. '%%' would match every chat.
      if (handle) {
        by.push("c.contact_handle LIKE @handle ESCAPE '\\'", "c.handle_norm LIKE @handle ESCAPE '\\'");
        params.handle = like(handle);
      }
      where.push(`(${by.join(' OR ')})`);
    }
    const cursor = decodeCursor(q.cursor);
    if (cursor) {
      where.push('(c.last_message_at < @cAt OR (c.last_message_at = @cAt AND c.id < @cId))');
      params.cAt = cursor.at;
      params.cId = cursor.id;
    }
    // P-34: chats whose last activity predates owned_since are hidden.
    where.push('(l.owned_since IS NULL OR c.last_message_at >= l.owned_since)');
    const rows = this.db
      .prepare(
        `SELECT c.* FROM chats c
         LEFT JOIN contacts ct ON ct.line_id = c.line_id AND ct.handle_norm = c.handle_norm
         LEFT JOIN lines l ON l.id = c.line_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY c.last_message_at DESC, c.id DESC LIMIT @limit`,
      )
      .all(params) as Row[];
    const page = rows.slice(0, limit).map((r) => this.toChatView(r));
    const last = page.at(-1);
    return { items: page, next_cursor: rows.length > limit && last ? encodeCursor(last.last_message_at, last.id) : null };
  }

  private toChatView(row: Row): ChatView {
    const lineId = String(row.line_id);
    const handle = String(row.contact_handle);
    const isGroup = row.is_group === 1;
    const preview = this.newestMessage(String(row.id));
    const owned = this.lineOwnedSince(lineId);
    return {
      id: String(row.id),
      line_id: lineId,
      contact_handle: handle,
      is_group: isGroup,
      member_count: num(row.member_count),
      outbound_number: str(row.outbound_number),
      last_message_at: String(row.last_message_at),
      health: chatHealth(json<ChatHealth>(row.health)), // a row written by an earlier version can hold more fields
      unread: num(row.unread) ?? 0,
      last_read_at: str(row.last_read_at),
      contact_name: isGroup ? null : this.contactName(lineId, handle),
      preview: preview
        ? {
            body: preview.body,
            direction: preview.direction,
            has_attachment: preview.attachments.length > 0,
            status: preview.status,
            service: preview.service,
            system: preview.system,
          }
        : null,
      last_service: (str(row.last_service) as Service) ?? preview?.service ?? null,
      binding_released_at: str(row.binding_released_at),
      hidden_by_owned_since: Boolean(owned && String(row.last_message_at) < owned),
    };
  }

  // ── messages ──────────────────────────────────────────────────────────────
  /** The SQL that selects a chat's messages: by chat id, or for a 1:1 chat by (line, handle). */
  private threadWhere(chatId: string): { sql: string; params: Record<string, unknown> } | null {
    const chat = this.chatRow(chatId);
    if (!chat) return null;
    if (chat.is_group === 1) return { sql: 'chat_id = @chatId', params: { chatId } };
    return {
      sql: '(chat_id = @chatId OR (chat_id IS NULL AND line_id = @lineId AND handle_norm = @handle))',
      params: { chatId, lineId: chat.line_id, handle: chat.handle_norm },
    };
  }

  newestMessage(chatId: string): MessageView | null {
    const where = this.threadWhere(chatId);
    if (!where) return null;
    const row = this.db
      .prepare(`SELECT data FROM messages WHERE ${where.sql} AND json_extract(data, '$.kind') != 'reaction' ORDER BY created_at DESC, id DESC LIMIT 1`)
      .get(where.params) as Row | undefined;
    return row ? (json<MessageView>(row.data) as MessageView) : null;
  }

  /** The id of the newest inbound message of a chat (mark-read repeat guard). */
  newestInboundId(chatId: string): string | null {
    const where = this.threadWhere(chatId);
    if (!where) return null;
    const row = this.db
      .prepare(`SELECT id FROM messages WHERE ${where.sql} AND direction = 'inbound' ORDER BY created_at DESC, id DESC LIMIT 1`)
      .get(where.params) as Row | undefined;
    return str(row?.id);
  }

  /** One page of a thread, oldest first, ending before `before` (a created_at). */
  thread(chatId: string, opts: { before?: string | null; limit?: number } = {}): { items: MessageView[]; hasMore: boolean } {
    const where = this.threadWhere(chatId);
    if (!where) return { items: [], hasMore: false };
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const rows = this.db
      .prepare(
        `SELECT data FROM messages WHERE ${where.sql} ${opts.before ? 'AND created_at < @before' : ''}
         AND json_extract(data, '$.kind') != 'reaction'
         ORDER BY created_at DESC, id DESC LIMIT @limit`,
      )
      .all({ ...where.params, before: opts.before ?? null, limit: limit + 1 }) as Row[];
    const items = rows
      .slice(0, limit)
      .map((r) => this.withLocal(json<MessageView>(r.data) as MessageView))
      .reverse();
    return { items, hasMore: rows.length > limit };
  }

  storedMessage(id: string): MessageView | null {
    const row = this.db.prepare('SELECT data FROM messages WHERE id = ?').get(id) as Row | undefined;
    return row ? (json<MessageView>(row.data) as MessageView) : null;
  }

  messageView(id: string): MessageView | null {
    const m = this.storedMessage(id);
    return m ? this.withLocal(m) : null;
  }

  /** Adds what the store holds beside the message: reactions and the group sender's name. */
  withLocal(m: MessageView): MessageView {
    // A message read from the API has no chat_id: place a 1:1 message by (line, handle).
    const chatId = m.chat_id ?? this.chatIdFor(m.line_id, m.direction === 'outbound' ? m.to : m.from);
    return {
      ...m,
      chat_id: chatId,
      reactions: this.reactionsFor(m.id),
      sender_name: m.direction === 'inbound' ? this.contactName(m.line_id, m.from) : null,
    };
  }

  putMessage(m: MessageView): void {
    const handle = normalizeHandle(m.direction === 'outbound' ? m.to : m.from);
    this.db
      .prepare(
        `INSERT INTO messages (id, line_id, chat_id, direction, handle_norm, status, created_at, body, inbox_send_id, data)
         VALUES (@id, @line_id, @chat_id, @direction, @handle, @status, @created_at, @body, @inbox_send_id, @data)
         ON CONFLICT(id) DO UPDATE SET chat_id = COALESCE(excluded.chat_id, messages.chat_id), status = excluded.status,
           body = excluded.body, inbox_send_id = COALESCE(excluded.inbox_send_id, messages.inbox_send_id), data = excluded.data`,
      )
      .run({
        id: m.id,
        line_id: m.line_id,
        chat_id: m.chat_id,
        direction: m.direction,
        handle,
        status: m.status,
        created_at: m.created_at,
        body: m.body,
        inbox_send_id: m.inbox_send_id,
        data: JSON.stringify({ ...m, reactions: [], sender_name: null }),
      });
  }

  deleteMessage(id: string): void {
    this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM reactions WHERE parent_message_id = ?').run(id);
  }

  bySendId(sendId: string): MessageView | null {
    const row = this.db.prepare('SELECT data FROM messages WHERE inbox_send_id = ? LIMIT 1').get(sendId) as Row | undefined;
    return row ? (json<MessageView>(row.data) as MessageView) : null;
  }

  /** API-sent outbound messages to this contact with this body (the duplicate-copy check, P-49). */
  apiCopiesOf(lineId: string, to: string, body: string | null): MessageView[] {
    const rows = this.db
      .prepare(
        `SELECT data FROM messages WHERE line_id = ? AND handle_norm = ? AND direction = 'outbound'
         AND COALESCE(body, '') = COALESCE(?, '') AND COALESCE(json_extract(data, '$.origin'), 'api') != 'device'
         ORDER BY created_at DESC LIMIT 5`,
      )
      .all(lineId, normalizeHandle(to), body) as Row[];
    return rows.map((r) => json<MessageView>(r.data) as MessageView);
  }

  /** Outbound messages not final and younger than 72 h, open chats first (reconcile step 4). */
  nonFinalOutbound(limit: number, openChatIds: string[] = []): MessageView[] {
    const since = this.iso(-72 * 3600_000);
    const rows = this.db
      .prepare(
        `SELECT data, chat_id FROM messages WHERE direction = 'outbound' AND status IN ('queued', 'scheduled', 'sent')
         AND created_at >= ? ORDER BY created_at DESC LIMIT 500`,
      )
      .all(since) as Row[];
    const msgs = rows.map((r) => json<MessageView>(r.data) as MessageView);
    const open = new Set(openChatIds);
    msgs.sort((a, b) => Number(open.has(b.chat_id ?? '')) - Number(open.has(a.chat_id ?? '')));
    return msgs.slice(0, limit);
  }

  /** Earlier outbound messages to the same contact that are not final (for the note under a held message). */
  earlierPending(m: MessageView): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM messages WHERE line_id = ? AND handle_norm = ? AND direction = 'outbound'
         AND status IN ('queued', 'scheduled') AND created_at < ? AND id != ? LIMIT 1`,
      )
      .get(m.line_id, normalizeHandle(m.to), m.created_at, m.id);
    return Boolean(row);
  }

  search(terms: string, limit = 50): MessageView[] {
    const rows = this.db
      .prepare(`SELECT data FROM messages WHERE body LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT ?`)
      .all(like(terms), limit) as Row[];
    return rows.map((r) => this.withLocal(json<MessageView>(r.data) as MessageView));
  }

  /** Retention (P-58): drops messages older than the cut-off. */
  purgeMessages(olderThanIso: string): number {
    const ids = this.db.prepare('SELECT id FROM messages WHERE created_at < ?').all(olderThanIso) as { id: string }[];
    for (const { id } of ids) this.deleteMessage(id);
    return ids.length;
  }

  // ── reactions ─────────────────────────────────────────────────────────────
  /** A message snapshot lists its reactions: it replaces what the store held for it. */
  replaceReactions(messageId: string, reactions: ReactionView[]): void {
    this.db.prepare('DELETE FROM reactions WHERE parent_message_id = ?').run(messageId);
    for (const r of reactions) this.upsertReaction(messageId, r, null);
  }

  upsertReaction(parentId: string, r: ReactionView, reactionId: string | null): void {
    const author = r.direction === 'outbound' ? 'line' : normalizeHandle(r.handle ?? '');
    this.db
      .prepare(
        `INSERT INTO reactions (parent_message_id, author, reaction_id, type, emoji, direction, handle, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(parent_message_id, author) DO UPDATE SET reaction_id = COALESCE(excluded.reaction_id, reactions.reaction_id),
           type = excluded.type, emoji = excluded.emoji, at = excluded.at`,
      )
      .run(parentId, author, reactionId, r.type, r.emoji, r.direction, r.handle, r.at);
  }

  removeReaction(parentId: string, direction: 'inbound' | 'outbound', handle: string | null): void {
    const author = direction === 'outbound' ? 'line' : normalizeHandle(handle ?? '');
    this.db.prepare('DELETE FROM reactions WHERE parent_message_id = ? AND author = ?').run(parentId, author);
  }

  reactionParentByReactionId(reactionId: string): string | null {
    const row = this.db.prepare('SELECT parent_message_id FROM reactions WHERE reaction_id = ?').get(reactionId) as Row | undefined;
    return str(row?.parent_message_id);
  }

  reactionsFor(messageId: string): ReactionView[] {
    const rows = this.db.prepare('SELECT * FROM reactions WHERE parent_message_id = ? ORDER BY at').all(messageId) as Row[];
    return rows.map((r) => ({
      type: String(r.type) as ReactionView['type'],
      emoji: str(r.emoji),
      direction: r.direction === 'outbound' ? 'outbound' : 'inbound',
      handle: str(r.handle),
      at: str(r.at),
    }));
  }

  // ── pending_sends ─────────────────────────────────────────────────────────
  /** Records a send by key. `retry`: the key was seen before (Try again). */
  /** Records a send. `firstAt`: when the first attempt with this key began, for a retry too (P-42). */
  recordPendingSend(key: string, lineId: string, to: string, bodyHash: string): { sameBody: boolean; retry: boolean; firstAt: string } {
    const row = this.db.prepare('SELECT body_hash, created_at FROM pending_sends WHERE idempotency_key = ?').get(key) as Row | undefined;
    if (row) return { sameBody: row.body_hash === bodyHash, retry: true, firstAt: String(row.created_at) };
    const firstAt = this.iso();
    this.db
      .prepare('INSERT INTO pending_sends (idempotency_key, line_id, to_handle, body_hash, state, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(key, lineId, normalizeHandle(to), bodyHash, 'sending', firstAt);
    return { sameBody: true, retry: false, firstAt };
  }

  settlePendingSend(key: string, state: string, messageId: string | null): void {
    this.db.prepare('UPDATE pending_sends SET state = ?, message_id = COALESCE(?, message_id) WHERE idempotency_key = ?').run(state, messageId, key);
  }

  trimPendingSends(olderThanIso: string): void {
    this.db.prepare('DELETE FROM pending_sends WHERE created_at < ?').run(olderThanIso);
  }

  // ── archived files ────────────────────────────────────────────────────────
  archivedFile(id: string): { path: string; content_type: string; filename: string; size_bytes: number } | null {
    const row = this.db.prepare('SELECT * FROM archived_files WHERE attachment_id = ?').get(id) as Row | undefined;
    if (!row) return null;
    return { path: String(row.path), content_type: String(row.content_type), filename: String(row.filename), size_bytes: Number(row.size_bytes) };
  }

  saveArchivedFile(id: string, path: string, contentType: string, filename: string, size: number): void {
    this.db
      .prepare('INSERT OR REPLACE INTO archived_files (attachment_id, path, content_type, filename, size_bytes, archived_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, path, contentType, filename, size, this.iso());
  }
}
