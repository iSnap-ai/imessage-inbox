-- Local store of the iSnap iMessage inbox, shared by every version of it.
-- Run this whole file at every start, outside any transaction (SQLite refuses
-- journal_mode inside one). Every statement is idempotent; there is no
-- migration table. Every *_at column holds UTC with milliseconds, for example
-- 2026-12-01T10:00:00.000Z, so text comparison orders them. JSON columns hold
-- the shapes PORTING.md names.
-- iSnap deletes messages 72 h or more after recording them, so this store
-- keeps the history this inbox saw, for INBOX_RETENTION_DAYS.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- Event ids already applied. Kept 7 days: a durable line.offline is
-- redelivered with the same event_id 72 h or more later.
CREATE TABLE IF NOT EXISTS events_seen (
  event_id     TEXT PRIMARY KEY,
  event_type   TEXT NOT NULL,
  received_at  TEXT NOT NULL,
  processed_at TEXT NOT NULL
);

-- Event bodies awaiting processing: verified webhooks (store, respond 204, then
-- process), and messages typed on the device that were kept (PORTING.md P-49).
-- `deferred_for` holds the id of our message when the event waits for it; NULL:
-- the next 60 s job runs it. A row goes only once its event has been processed.
CREATE TABLE IF NOT EXISTS inbox_events (
  event_id     TEXT PRIMARY KEY,
  body         TEXT NOT NULL,
  received_at  TEXT NOT NULL,
  deferred_for TEXT
);

-- Every line id GET /v1/lines/my has ever returned: the known-line set.
CREATE TABLE IF NOT EXISTS lines (
  id                    TEXT PRIMARY KEY,
  data                  TEXT NOT NULL,           -- last GET /v1/lines/my row (JSON)
  in_list               INTEGER NOT NULL DEFAULT 1,
  left_list_at          TEXT,
  owned_since           TEXT,                    -- set by the owner: earlier history is hidden
  protection            TEXT,                    -- JSON, from line.protection_changed
  protection_changed_at TEXT,
  phone_changed_at      TEXT,
  capabilities          TEXT,                    -- runtime_capabilities snapshot (JSON)
  apple_id_flagged      INTEGER NOT NULL DEFAULT 0,
  last_event            TEXT,
  last_event_at         TEXT,
  ended_at              TEXT,
  first_seen_at         TEXT NOT NULL
);

-- Last GET /v1/attention response, replaced on each read.
CREATE TABLE IF NOT EXISTS attention (
  line_id TEXT PRIMARY KEY,
  data    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
  id                  TEXT PRIMARY KEY,
  line_id             TEXT NOT NULL,
  contact_handle      TEXT NOT NULL,
  handle_norm         TEXT NOT NULL,
  is_group            INTEGER,                   -- NULL when the API did not say
  member_count        INTEGER,
  outbound_number     TEXT,
  last_message_at     TEXT NOT NULL,
  health              TEXT,                      -- JSON
  unread              INTEGER NOT NULL DEFAULT 0, -- local; never iSnap's unread_count
  last_read_at        TEXT,
  remote_cursor       TEXT,                      -- history paging from GET /v1/messages
  remote_done         INTEGER NOT NULL DEFAULT 0,
  binding_released_at TEXT,
  last_service        TEXT
);
CREATE INDEX IF NOT EXISTS chats_order ON chats (last_message_at DESC, id DESC);

-- 1:1 placement only: (line, normalized handle) → chat. Never a group member.
CREATE TABLE IF NOT EXISTS chat_keys (
  line_id     TEXT NOT NULL,
  handle_norm TEXT NOT NULL,
  chat_id     TEXT NOT NULL,
  PRIMARY KEY (line_id, handle_norm)
);

-- Names come only from message.received `contact_name` (P-48).
CREATE TABLE IF NOT EXISTS contacts (
  line_id      TEXT NOT NULL,
  handle_norm  TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (line_id, handle_norm)
);

CREATE TABLE IF NOT EXISTS messages (
  id            TEXT PRIMARY KEY,
  line_id       TEXT NOT NULL,
  chat_id       TEXT,                            -- local; set from events that carry it
  direction     TEXT NOT NULL,
  handle_norm   TEXT NOT NULL,                   -- the contact: `to` outbound, `from` inbound
  status        TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  body          TEXT,
  inbox_send_id TEXT,                            -- metadata.inbox_send_id
  data          TEXT NOT NULL                    -- merged MessageView (JSON)
);
CREATE INDEX IF NOT EXISTS messages_contact ON messages (line_id, handle_norm, created_at);
CREATE INDEX IF NOT EXISTS messages_chat ON messages (chat_id, created_at);
CREATE INDEX IF NOT EXISTS messages_send ON messages (inbox_send_id);

-- One reaction per author per message. Author is 'line' for our own.
CREATE TABLE IF NOT EXISTS reactions (
  parent_message_id TEXT NOT NULL,
  author            TEXT NOT NULL,
  reaction_id       TEXT,
  type              TEXT NOT NULL,
  emoji             TEXT,
  direction         TEXT NOT NULL,
  handle            TEXT,
  at                TEXT,
  PRIMARY KEY (parent_message_id, author)
);

-- Sends in flight, by idempotency key. The body is kept only as a hash.
CREATE TABLE IF NOT EXISTS pending_sends (
  idempotency_key TEXT PRIMARY KEY,
  line_id         TEXT NOT NULL,
  to_handle       TEXT NOT NULL,
  body_hash       TEXT NOT NULL,
  message_id      TEXT,
  state           TEXT NOT NULL,
  created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_state (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- Drives /api/live resume: an event id on the browser channel is a seq here.
CREATE TABLE IF NOT EXISTS change_log (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  kind      TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  at        TEXT NOT NULL
);

-- Received files copied before they expire (the optional archive, off by default).
CREATE TABLE IF NOT EXISTS archived_files (
  attachment_id TEXT PRIMARY KEY,
  path          TEXT NOT NULL,
  content_type  TEXT NOT NULL,
  filename      TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  archived_at   TEXT NOT NULL
);
