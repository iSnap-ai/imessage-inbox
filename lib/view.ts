/**
 * Browser-safe view types. Route handlers return these shapes and client
 * components render them. They keep iSnap's field names (snake_case) so the
 * source of each field is obvious; fields marked "local" exist only in this
 * inbox's store.
 *
 * Nothing here may import server code or the SDK.
 */

export type Service = 'iMessage' | 'SMS' | 'RCS' | null;
export type MessageStatus = 'queued' | 'scheduled' | 'sent' | 'delivered' | 'read' | 'failed' | 'cancelled';
export type TapbackType = 'love' | 'like' | 'dislike' | 'laugh' | 'emphasize' | 'question';
export type ReactionKind = TapbackType | 'custom';
export type CapabilityState = 'active' | 'degraded' | 'disabled';
export type ChatHealthStatus = 'healthy' | 'at_risk' | 'critical' | 'opted_out';

export const TAPBACKS: readonly TapbackType[] = ['love', 'like', 'dislike', 'laugh', 'emphasize', 'question'];

export type Effect =
  | { type: 'bubble'; name: 'slam' | 'loud' | 'gentle' | 'invisible' }
  | {
      type: 'screen';
      name: 'confetti' | 'balloons' | 'love' | 'lasers' | 'fireworks' | 'celebration' | 'shooting_star' | 'echo' | 'spotlight';
    };

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

/** A line as `GET /v1/lines/my` returns it, plus local state. */
export interface LineView {
  id: string;
  phone_number: string; // '' for a shared line or a BYOD line with no number yet
  billing_tier: string;
  byod: boolean;
  shared: boolean;
  test_line: boolean;
  inbound_only: boolean;
  capabilities: string[];
  status: string; // 'active' | 'reserved' | others
  cancel_at: string | null; // [N] in SDK 2.4.0 types
  pending_variant: { inbound_only: boolean; effective_at: string } | null; // [N]
  label: string | null; // metadata.inbox_label (O18)
  health_score: { score: number | null; band: string; top_factors: { id: string; label: string }[] } | null; // [N]
  protection: { state: string; reason: string | null; still_sending: string | null; changed_at: string | null } | null; // [M]
  // local
  in_list: boolean; // false once listMine() stopped returning it
  ended: boolean; // after line.terminated
  owned_since: string | null; // I13
  apple_id_flagged: boolean;
  last_line_event: string | null; // e.g. 'line.offline', 'line.degraded'
  runtime_capabilities: Record<string, CapabilityState> | null; // BYOD only
  in_attention: boolean;
  unread: number;
}

export interface ChatHealth {
  status: ChatHealthStatus;
  reason: string | null;
  unanswered_outbound: number;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
}

export interface ChatPreview {
  body: string | null;
  direction: 'inbound' | 'outbound';
  has_attachment: boolean;
  status: MessageStatus;
  service: Service;
  system: boolean;
}

/** A chat as `GET /v1/chats` returns it, plus local state. */
export interface ChatView {
  id: string;
  line_id: string;
  contact_handle: string;
  is_group: boolean; // [N]
  member_count: number | null; // [N]
  outbound_number: string | null;
  last_message_at: string;
  health: ChatHealth | null; // [N]; null on groups and trial lines
  // local
  unread: number; // never iSnap's unread_count (C3)
  last_read_at: string | null;
  contact_name: string | null; // from message.received only (I8)
  preview: ChatPreview | null; // newest stored message
  last_service: Service; // last known service in this chat
  binding_released_at: string | null; // shared lines (I11)
  hidden_by_owned_since: boolean; // I13
}

export interface AttachmentRef {
  id: string;
  content_type: string;
  filename: string;
  size_bytes: number;
  duration_ms: number | null;
  expires_at: string | null; // not in the 2.4.0 MessageAttachmentV1 type: read defensively
}

export interface ReactionView {
  type: ReactionKind;
  emoji: string | null;
  direction: 'inbound' | 'outbound';
  handle: string | null; // from_handle (inbound) or actor_handle (outbound)
  at: string | null;
}

export interface QueueInfo {
  queue_position: number;
  is_new_contact: boolean;
  messages_ahead_in_queue?: number;
  daily_slot_of?: string;
  target_activity_hour?: number;
  next_slot_available_at?: string;
  reply_lane?: boolean;
  daily_replies_used?: number;
  daily_reply_limit?: number;
}

/** Hold details, read defensively. Unknown keys are ignored. */
export interface ReasonDetail {
  used?: number;
  limit?: number;
  resets_at?: string | null;
  next_at?: string | null;
  replied?: number;
  of?: number;
  recipients?: number;
  spread_until?: string | null;
}

/** A message as `GET /v1/messages/{id}` returns it (merged by the status rules), plus local state. */
export interface MessageView {
  id: string;
  line_id: string;
  chat_id: string | null; // local
  direction: 'inbound' | 'outbound';
  kind: 'message' | 'voice' | 'reaction';
  from: string;
  to: string;
  body: string | null;
  status: MessageStatus;
  service: Service;
  effect: Effect | null;
  reply_to_message_id: string | null;
  use_typing_indicator: boolean;
  system: boolean;
  attachments: AttachmentRef[];
  reactions: ReactionView[];
  scheduled_for: string | null;
  schedule_reason: string | null;
  reply_lane: boolean;
  priority: boolean;
  cancel_on_reply: boolean;
  ignore_quiet_hours: boolean;
  created_at: string;
  queued_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  failed_at: string | null;
  cancelled_at: string | null;
  error_code: string | null;
  error_message: string | null; // shown in Details only
  // [M] read defensively
  content_retained: boolean | null;
  reason_detail: ReasonDetail | null;
  sender_in_contacts: boolean | null;
  // local
  inbox_send_id: string | null; // metadata.inbox_send_id (§4.8)
  queue_info: QueueInfo | null; // from the 202 only
  origin: 'api' | 'device' | null;
  fallback: { service: string; at: string | null } | null; // message.fallback_triggered (C6)
  held_at: string | null; // message.held [M]
  sender_name: string | null; // group sender (I8)
}

export interface QuotaView {
  line_id: string;
  new_contacts: { used: number; limit: number; frees_at: string | null; warning: boolean };
  known_contacts: { used: number; limit: number; frees_at: string | null; warning: boolean };
  messages: { used: number; limit: number; frees_at: string | null; warning: boolean };
  hourly: { used: number; limit: number; frees_at: string | null; warning: boolean };
  minute: { used: number; limit: number; frees_at: string | null; warning: boolean };
  replies: { used: number; limit: number; frees_at: string | null };
  priority: { used: number; limit: number; remaining: number } | null; // [N]
  cold_contacts: { used: number; limit: number; remaining: number } | null; // [N]
  warming: { stage: string; active_days: number; active_days_until_warm: number | null } | null; // [N]
}

/** Line health: the BYOD shape, or one of the two shapes of other lines. */
export type LineHealthView =
  | {
      kind: 'byod';
      state: string;
      last_heartbeat_at: string | null;
      last_offline_at: string | null;
      apple_id_flagged: boolean;
      bridge_version: string | null;
      device_state: string | null;
      runtime_capabilities: Record<string, CapabilityState> | null;
      storage_free_bytes: number | null;
      daily_quota_remaining: number | null;
      last_error: string | null; // free text, never an enum
      warnings: string[] | null; // null: not measured, never "no warning"
    }
  | { kind: 'rental'; state: string | null } // newest types: { byod: false, state }
  | { kind: 'not_exposed' }; // 403 rental_health_not_exposed (docs, SDK 2.4.0)

export interface QueueItemView {
  id: string;
  to: string;
  body: string | null; // "" stands for a message whose text is null
  status: string;
  scheduled_for: string | null;
  schedule_reason: string | null;
  queue_position: number;
  is_new_contact: boolean | null;
  target_activity_hour: number | null;
  timezone: string | null;
  created_at: string;
  cancellable: boolean; // only items known to be messages (not reactions)
}

export interface QueuePage {
  summary: {
    total_queued: number;
    total_scheduled: number;
    total_delivered_to_device: number;
    next_scheduled_at: string | null;
    last_scheduled_at: string | null;
    timezone: string | null;
    waiting_by_reason: Record<string, number> | null; // [M]
  };
  items: QueueItemView[];
  next_cursor: string | null;
}

export interface LineConfigView {
  quota_overflow_behavior: string;
  timezone: string;
  default_use_typing_indicator: boolean;
  reply_window_hours: number | null;
  activity_curve: { hour: number; weight: number }[];
}

export interface LineReportView {
  score: number | null;
  band: string;
  summary: string;
  items: { factor_id: string; explanation: string; action: string }[];
}

export interface ScorePoint {
  hour: string;
  score: number | null;
  band: string;
}

export interface AttentionEntry {
  line_id: string;
  phone_number: string | null;
  ownership: string;
  since: string | null;
  reasons: string[];
  detail_withheld: boolean;
}

export interface Participant {
  handle: string;
  joined_at: string;
}

export interface LookupView {
  handle: string;
  imessage: boolean | null;
  pending: boolean;
  retry_after: number | null;
}

export interface KeyCheck {
  ok: boolean;
  kind: 'api_live' | 'api_test' | 'trial' | 'unknown' | 'demo';
  lines: number;
  code?: string;
}

export interface AttachmentStatusView {
  id: string;
  status: string; // plain string; unknown values mean "waiting"
  filename: string;
  content_type: string;
  size_bytes: number;
  expires_at: string | null;
  uploaded_at: string | null;
  warnings: string[];
}

export type LiveState = 'live' | 'reconnecting' | 'syncing' | 'auth_error' | 'stream_limit' | 'webhooks' | 'demo';

export interface LiveStatus {
  state: LiveState;
  retry_after_s?: number | null;
  last_event_at?: string | null;
}

export interface SendInput {
  line_id: string;
  to: string;
  body?: string;
  attachments?: string[];
  reply_to_message_id?: string;
  effect?: Effect;
  use_typing_indicator?: boolean;
  ignore_quiet_hours?: boolean;
  priority?: boolean;
  cancel_on_reply?: boolean;
  contact_origin?: 'inbound' | 'opted_in' | 'cold';
}

export interface SendResult {
  message: MessageView;
}

export interface CardInput {
  first_name: string;
  last_name?: string;
  phone_numbers?: string[];
  emails?: string[];
  organization?: string;
  note?: string;
  ignore_quiet_hours?: boolean;
}

/** The error shape every /api route returns. Never carries iSnap's `message`. */
export interface ApiErrorBody {
  error: {
    status: number;
    code: string;
    kind: 'api' | 'connection' | 'app';
    trace_id: string | null;
    request_id: string | null;
    retry_after: number | null; // seconds
    issues: { path: string; code: string }[];
  };
}

/** Patches on the browser live channel (GET /api/live). */
export type LivePatch =
  | { type: 'message.upsert'; message: MessageView }
  | { type: 'chat.upsert'; chat: ChatView }
  | { type: 'reactions'; message_id: string; reactions: ReactionView[] }
  | { type: 'typing'; chat_id: string; typing: boolean; handle: string | null }
  | { type: 'line.status'; line: LineView }
  | { type: 'quota.invalidate'; line_id: string }
  | { type: 'connection'; status: LiveStatus }
  | { type: 'resync' };

/**
 * Optional features a server may leave out (other versions of this inbox can
 * ship without them). The UI hides what a server does not list. The list is
 * open: unknown names are ignored.
 * - `archive`: received files copied before they expire (I16).
 * - `webhook_admin`: replay a delivery, turn a subscription on, catch up (I14).
 */
export type Feature = 'archive' | 'webhook_admin';
export const FEATURES: readonly Feature[] = ['archive', 'webhook_admin'];

export interface AppInfo {
  mode: 'demo' | 'live';
  key_kind: KeyCheck['kind'];
  read_receipts: 'open' | 'manual';
  max_upload_bytes: number;
  archive_attachments: boolean;
  features: string[];
}

/** True when the server lists the feature. */
export function hasFeature(app: AppInfo | null | undefined, feature: Feature): boolean {
  return Boolean(app?.features?.includes(feature));
}

// ── Named request and response bodies of the app's /api routes ──────────────
// kit/contract/routes.json refers to these by name (kit/schemas/view.schema.json).

/** `{ok: true}`: health, login, logout, demo reset and webhook actions. */
export interface OkResponse {
  ok: true;
}

/** An empty JSON object (a reaction was requested: 202). */
export type EmptyObject = Record<string, never>;

/** GET /api/app */
export interface AppResponse {
  app: AppInfo;
  lines: LineView[];
  status: LiveStatus;
}

/** PATCH /api/lines/{id}: `owned_since` (local) and the line label. */
export interface LinePatchRequest {
  owned_since?: string | null;
  label?: string | null;
}

/** POST /api/chats: the conversation list with a search (terms never in a URL). */
export interface ChatListRequest {
  line?: string;
  filter?: 'all' | 'unread' | 'health';
  search?: string;
  cursor?: string;
}

/** GET /api/chats/{id}/messages: oldest first. */
export interface ThreadPage {
  items: MessageView[];
  has_more: boolean;
}

/** POST /api/chats/{id}/read (the body is optional). */
export interface ReadRequest {
  manual?: boolean;
}

/** POST /api/chats/{id}/read */
export interface ReadResult {
  marked: boolean;
  refused: string | null;
  here_only: boolean;
}

/** POST and DELETE /api/chats/{id}/typing */
export interface TypingResult {
  sent: boolean;
}

/** POST /api/chats/{id}/contact-card */
export interface ContactCardRequest {
  key: string;
  card: CardInput;
}

/** 202 of POST /api/chats/{id}/contact-card */
export interface ContactCardResult {
  messageId: string;
}

/** POST /api/messages: the client's idempotency key, and `chat_id` or `line_id` + `to`. */
export interface SendRequest {
  key: string;
  chat_id?: string;
  line_id?: string;
  to?: string;
  body?: string;
  attachments?: string[];
  reply_to_message_id?: string;
  effect?: Effect;
  use_typing_indicator?: boolean;
  ignore_quiet_hours?: boolean;
  priority?: boolean;
  cancel_on_reply?: boolean;
  contact_origin?: 'inbound' | 'opted_in' | 'cold';
}

/** 202 of POST /api/messages */
export interface SendResponse {
  message: MessageView;
  chat_id: string | null;
}

/** POST /api/messages/{id}/reactions */
export interface ReactionRequest {
  type: TapbackType;
}

/** DELETE /api/messages/{id}/reactions */
export interface ReactionRemoved {
  removed: boolean;
}

/** POST /api/lookup */
export interface LookupRequest {
  handle: string;
  line_id?: string;
}

/** 201 of POST /api/attachments */
export interface UploadResult {
  attachmentId: string;
  warnings: string[];
}

/** POST /api/search */
export interface SearchRequest {
  terms: string;
}

/** Fleet figures (GET /v1/fleet/health): every line on iSnap, anonymous. */
export interface FleetView {
  median: number | null;
  lowest_tenth: number | null;
  back_per_100: number | null;
  rated: number | null;
  one_way: number | null;
}

/** GET /api/status */
export interface StatusResponse {
  connection: LiveStatus;
  api: { status: string; version: string | null };
  fleet: FleetView | null;
}

export interface WebhookView {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  failure_count: number | null;
  last_success_at: string | null;
  last_failure_at: string | null;
}

/** A webhook delivery. Never carries request_body_snippet: it holds personal data. */
export interface DeliveryView {
  id: string;
  event_type: string | null;
  status: string;
  response_status: number | null;
  attempt_number: number;
  created_at: string;
  next_retry_at: string | null;
}

/** GET /api/settings/webhooks: subscriptions with their failed deliveries. */
export interface WebhooksResponse {
  mode: 'stream' | 'webhook';
  subscriptions: (WebhookView & { failed: DeliveryView[] })[];
}

/** POST /api/settings/webhooks (the optional `webhook_admin` feature). */
export interface WebhookActionRequest {
  action: 'replay' | 'activate' | 'reconcile';
  id?: string;
  delivery_id?: string;
}

/** POST /api/login */
export interface LoginRequest {
  password: string;
}

/** POST /api/demo */
export interface DemoRequest {
  action: 'reset' | 'inbound';
  chat_id?: string;
}

/** GET /api/demo: the demo backend's write log. */
export interface DemoCalls {
  calls: { op: string; id: string; at: string }[];
}

/** POST /api/demo: `{ok: true}` after a reset; `{messageId}`, or null for an unknown chat, after `inbound`. */
export type DemoActionResult = OkResponse | ContactCardResult | null;

/** A page of the conversation list (Page<ChatView>, named for the schema). */
export interface ChatPage {
  items: ChatView[];
  next_cursor: string | null;
}
