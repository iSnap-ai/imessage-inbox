import 'server-only';
import type {
  AttachmentStatusView,
  DeliveryView,
  FleetView,
  WebhookView,
  AttentionEntry,
  CardInput,
  KeyCheck,
  LineConfigView,
  LineHealthView,
  LineReportView,
  LookupView,
  Participant,
  QueuePage,
  QuotaView,
  ScorePoint,
  SendInput,
  TapbackType,
} from '@/lib/view';

export type { DeliveryView, FleetView, WebhookView };

/**
 * The one data interface. Route handlers and jobs reach iSnap only
 * through it. Two implementations:
 *
 * - IsnapBackend (lib/backend/isnap/backend.ts): the real API through @isnap/sdk.
 * - DemoBackend  (lib/backend/demo/backend.ts): a fictional iSnap in process,
 *   with no network. Its events use the exact iSnap envelope.
 *
 * The comment on each method names the SDK call or route it maps to. Methods
 * return remote data mapped to view shapes; local state (unread, names,
 * previews) is filled in by the store, not here.
 */
export interface InboxBackend {
  readonly mode: 'demo' | 'live';

  // Lines
  checkKey(): Promise<KeyCheck>; // lines.listMine(): never send a message to test a key
  listLines(): Promise<RemoteLine[]>; // lines.listMine()
  getLine(id: string): Promise<RemoteLine | null>; // lines.get(id): 404 for shared, test and pool lines
  lineHealth(id: string): Promise<LineHealthView>; // lines.health(id)
  lineQuota(id: string): Promise<QuotaView>; // lines.quota(id)
  lineConfig(id: string): Promise<LineConfigView>; // lines.getConfig(id)
  lineQueue(id: string, q: { status?: 'queued' | 'scheduled'; limit?: number; cursor?: string }): Promise<QueuePage>; // lines.queue
  lineReport(id: string): Promise<LineReportView>; // lines.healthReport(id)
  lineScoreHistory(id: string, since?: string): Promise<ScorePoint[]>; // lines.healthScore(id, { since })
  patchLineMetadata(id: string, metadata: Record<string, unknown>): Promise<RemoteLine>; // lines.patch(id, { metadata }): merged, null removes a key
  attention(): Promise<AttentionEntry[]>; // request('GET', '/v1/attention')

  // Chats and messages
  listChats(q: ChatQuery): Promise<{ items: RemoteChat[]; next_cursor: string | null }>; // GET /v1/chats
  getChat(id: string): Promise<RemoteChat | null>; // chats.get(id)
  participants(chatId: string, at?: string): Promise<Participant[]>; // GET /v1/chats/{id}/participants
  /** `interactive`: a person waits for this read (an opened or scrolled thread), so it has their limits (P-55). */
  listMessages(q: MessageQuery, opts?: { interactive?: boolean }): Promise<{ items: RemoteMessage[]; next_cursor: string | null }>; // GET /v1/messages
  getMessage(id: string): Promise<RemoteMessage | null>; // messages.get(id); NotFoundError → null
  send(input: SendInput, idempotencyKey: string, metadata: Record<string, string>): Promise<RemoteMessage>; // messages.send
  cancel(id: string): Promise<RemoteMessage>; // messages.cancel
  addReaction(messageId: string, type: TapbackType, key: string): Promise<void>; // messages.addReaction
  removeReaction(messageId: string, key: string): Promise<{ removed: boolean }>; // messages.removeReaction
  markRead(chatId: string): Promise<{ readAt: string; markedCount: number }>; // chats.markRead(id, {})
  typingStart(chatId: string): Promise<{ expiresAt: string }>; // chats.typingStart(id, {})
  typingStop(chatId: string): Promise<void>; // chats.typingStop(id)
  shareContactCard(chatId: string, card: CardInput, key: string): Promise<{ messageId: string }>; // chats.shareContactCard
  lookup(handle: string, fromLineId?: string): Promise<LookupView>; // lookup.check

  // Files
  upload(meta: { filename: string; contentType: string }, bytes: Uint8Array, key: string): Promise<{ attachmentId: string; warnings: string[] }>;
  getAttachment(id: string): Promise<AttachmentStatusView>; // attachments.get
  openFile(id: string): Promise<{ body: ReadableStream<Uint8Array>; contentType: string; filename: string; size: number | null }>; // size: of these bytes, null when not known

  // Status
  apiStatus(): Promise<{ status: string; version: string | null }>; // client.health() + client.version()
  fleet(): Promise<FleetView | null>; // fleet.health()

  // Events: one source per process. `sink` receives each event body exactly as delivered (a JSON string).
  startEvents(sink: (raw: string) => Promise<void>, onStatus: (s: EventSourceStatus) => void, ctx?: EventSourceContext): { stop(): void };
  /** Reports every 429 rate_limit_exceeded of any call but the opening of the stream, with its retry_after (60 when none), from the first call on. */
  onRateLimited?(fn: (retryAfterS: number) => void): void;

  // Webhook subscriptions. Demo returns fictional rows.
  webhooks: WebhookAdmin;
}

export interface WebhookAdmin {
  list(): Promise<WebhookView[]>; // webhooks.list
  deliveries(id: string, status?: 'pending' | 'success' | 'failed'): Promise<DeliveryView[]>; // webhooks.deliveries
  replay(id: string, deliveryId: string): Promise<void>; // webhooks.replay, maxRetries 0
  setActive(id: string, active: true): Promise<void>; // webhooks.update(id, { active: true }): ends the Inactive state only
}



/** What an event source may read from the store: the feed skips events already seen. */
export interface EventSourceContext {
  isSeen(eventId: string): boolean;
  getState(key: string): string | null;
  setState(key: string, value: string): void;
  /** Unix ms until which background work waits after a 429 rate_limit_exceeded (0: not paused). */
  pausedUntil?(): number;
}

export type EventSourceStatus =
  | { state: 'opened' } // a stream (re)opened, or the demo started: run reconcile
  | { state: 'live' }
  | { state: 'reconnecting' }
  | { state: 'auth_error' }
  | { state: 'stream_limit'; retryAfterS: number | null }
  | { state: 'rate_limited'; retryAfterS: number }; // the stream's own opening got a 429 rate_limit_exceeded: stream_limit, and pause the jobs

export interface ChatQuery {
  line_id?: string;
  since?: string;
  health?: string;
  cursor?: string;
  limit?: number;
}

export interface MessageQuery {
  line_id?: string;
  contact?: string; // in the SDK types, not in the docs
  since?: string;
  until?: string;
  sort?: 'created_at' | 'scheduled_for';
  order?: 'asc' | 'desc';
  status?: string;
  cursor?: string;
  limit?: number;
}

/**
 * Remote shapes: the fields of iSnap's Line, Chat and MessageV1 the inbox
 * reads, typed loosely enough that both backends can produce them and that
 * newer optional fields can be read defensively.
 */
export interface RemoteLine {
  id: string;
  phone_number: string;
  billing_tier: string;
  byod: boolean;
  shared: boolean;
  test_line: boolean;
  inbound_only: boolean;
  capabilities: unknown;
  status: string;
  cancel_at?: string | null;
  pending_variant?: { inbound_only: boolean; effective_at: string } | null;
  metadata: Record<string, unknown> | null;
  health_score?: { score: number | null; band: string; top_factors?: { id: string; label: string }[] } | null;
  protection?: { state?: string; reason?: string | null; still_sending?: string | null } | null; // newer than SDK 2.4.0
  created_at: string;
}

export interface RemoteChat {
  id: string;
  line_id: string;
  contact_handle: string;
  is_group?: boolean;
  member_count?: number | null;
  outbound_number: string | null;
  last_message_at: string;
  health?: {
    status: string;
    reason: string | null;
    unanswered_outbound: number;
    last_inbound_at: string | null;
    last_outbound_at: string | null;
  } | null;
}

export interface RemoteMessage {
  id: string;
  line_id: string;
  direction: 'inbound' | 'outbound';
  kind: 'message' | 'voice' | 'reaction';
  to: string;
  from: string;
  body: string | null;
  channel?: string;
  service: string | null;
  status: string;
  effect?: unknown;
  reply_to_message_id: string | null;
  use_typing_indicator?: boolean;
  metadata: Record<string, unknown> | null;
  system?: boolean;
  attachments: { id: string; content_type: string; filename: string; size_bytes: number; duration_ms: number | null; expires_at?: string | null }[];
  reactions: { reaction_type: string; reaction_emoji: string | null; from_handle: string; direction: string; created_at: string }[];
  scheduled_for: string | null;
  schedule_reason: string | null;
  reply_lane?: boolean;
  priority?: boolean;
  ignore_quiet_hours?: boolean;
  cancel_on_reply?: boolean;
  queue_info?: Record<string, unknown> | null;
  created_at: string;
  queued_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  failed_at: string | null;
  cancelled_at: string | null;
  error_code: string | null;
  error_message: string | null;
  // newer than SDK 2.4.0, read defensively
  content_retained?: boolean;
  reason_detail?: Record<string, unknown> | null;
  sender_in_contacts?: boolean | null;
}
