import 'server-only';
import type { ISnapClient, LookupResult, QuotaSnapshot, SendMessageBody, ShareContactCardBody } from '@isnap/sdk';
import { PermissionDeniedError } from '@isnap/sdk';
import type {
  ChatQuery,
  DeliveryView,
  EventSourceContext,
  EventSourceStatus,
  FleetView,
  InboxBackend,
  MessageQuery,
  RemoteChat,
  RemoteLine,
  RemoteMessage,
  WebhookAdmin,
  WebhookView,
} from '@/lib/backend/types';
import { BackendError } from '@/lib/backend/errors';
import type {
  AttachmentStatusView,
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
import { keyKind, type Env } from '@/lib/env';
import { attentionEntry, pendingVariant } from '@/lib/events/map';
import { stamp } from '@/lib/timestamps';
import { log } from '@/lib/log';
import { createClients, type ClientOptions, type Clients } from './client';
import { call, invalidResponse, isNotFound, requiredList, toBackendError } from './errors';
import { waitingByReason, type AttentionEntry, type CursorPage, type LineHealthX, type LineX, type MessageX, type Participant as RemoteParticipant, type QueueSummaryX, type WebhookX } from './compat';
import { StreamConsumer } from './stream';
import { pollFeed } from './feed';
import { timerMs } from '@/lib/wait';

/**
 * IsnapBackend: the InboxBackend on the real iSnap API, through @isnap/sdk
 * 2.4.0. Each method names its SDK call or route. Per-call options (P-55):
 *
 * | Call                                  | Option                                  |
 * | messages.send                         | the draft's idempotency key             |
 * | messages.addReaction / removeReaction | a new idempotency key per action        |
 * | chats.shareContactCard                | idempotency key and maxRetries: 0       |
 * | webhooks.replay                       | maxRetries: 0 (ignores Idempotency-Key) |
 *
 * Operations with no SDK method go through `client.request` (GET
 * /v1/attention, GET /v1/chats/{chat_id}/participants), and so do the list
 * calls that must resume from a cursor (GET /v1/chats, GET /v1/messages):
 * the SDK's iterators hide the cursor.
 */
export class IsnapBackend implements InboxBackend {
  readonly mode = 'live' as const;
  readonly clients: Clients;
  private rateLimitedHook: ((retryAfterS: number) => void) | null = null;

  constructor(
    private readonly env: Pick<Env, 'apiKey' | 'baseUrl' | 'events' | 'feedPollSeconds' | 'lineIds'>,
    clientOptions: Partial<ClientOptions> = {},
  ) {
    this.clients = createClients({
      apiKey: env.apiKey,
      baseUrl: env.baseUrl,
      onRateLimited: (s) => this.rateLimitedHook?.(s),
      ...clientOptions,
    });
  }

  private get ui(): ISnapClient {
    return this.clients.interactive;
  }

  private get bg(): ISnapClient {
    return this.clients.background;
  }

  /** Interactive call options: the overall deadline (P-55). */
  private o(extra: { idempotencyKey?: string; maxRetries?: number; query?: Record<string, string | number | undefined> } = {}) {
    return { signal: this.clients.deadline(), ...extra };
  }

  // ── lines ─────────────────────────────────────────────────────────────────
  async checkKey(): Promise<KeyCheck> {
    const kind = keyKind(this.env.apiKey);
    try {
      // GET /v1/lines/my: the docs say never to send a message to check a key.
      const r = await this.ui.lines.listMine(this.o());
      return { ok: true, kind, lines: requiredList(r, 'lines').length };
    } catch (err) {
      const e = toBackendError(err);
      return { ok: false, kind, lines: 0, code: e.code };
    }
  }

  async listLines(): Promise<RemoteLine[]> {
    // GET /v1/lines/my: active and reserved lines only, in one response.
    const r = await call(() => this.bg.lines.listMine());
    return requiredList(r, 'lines').map((l) => toRemoteLine(l as LineX));
  }

  async getLine(id: string): Promise<RemoteLine | null> {
    try {
      // GET /v1/lines/{id}: 404 for shared, test and pool lines.
      return toRemoteLine((await this.ui.lines.get(id, this.o())) as LineX);
    } catch (err) {
      if (isNotFound(err)) return null;
      throw toBackendError(err);
    }
  }

  async lineHealth(id: string): Promise<LineHealthView> {
    try {
      // GET /v1/lines/{id}/health
      const h = (await this.ui.lines.health(id, this.o())) as LineHealthX;
      if (h.byod === false) return { kind: 'rental', state: h.state ?? null };
      return {
        kind: 'byod',
        state: h.state,
        last_heartbeat_at: stamp(h.last_heartbeat_at),
        last_offline_at: stamp(h.last_offline_at),
        apple_id_flagged: h.apple_id_flagged,
        bridge_version: h.bridge_version,
        device_state: h.device_state,
        runtime_capabilities: h.runtime_capabilities,
        storage_free_bytes: h.storage_free_bytes,
        daily_quota_remaining: h.daily_quota_remaining,
        last_error: h.last_error,
        warnings: h.warnings ?? null, // null: not measured, never "no warning"
      };
    } catch (err) {
      // Docs and SDK 2.4.0: non-BYOD lines get 403 rental_health_not_exposed.
      if (err instanceof PermissionDeniedError && err.code === 'rental_health_not_exposed') return { kind: 'not_exposed' };
      throw toBackendError(err);
    }
  }

  async lineQuota(id: string): Promise<QuotaView> {
    // GET /v1/lines/{id}/quota
    const q = await call(() => this.ui.lines.quota(id, this.o()));
    return toQuotaView(q);
  }

  async lineConfig(id: string): Promise<LineConfigView> {
    // GET /v1/lines/{id}/config (read only: the app never calls updateConfig)
    const c = await call(() => this.ui.lines.getConfig(id, this.o()));
    return {
      quota_overflow_behavior: c.config.quota_overflow_behavior,
      timezone: c.config.timezone,
      default_use_typing_indicator: c.config.default_use_typing_indicator,
      reply_window_hours: c.config.reply_window_hours ?? null,
      activity_curve: (c.config.activity_curve ?? []).map((h) => ({ hour: h.hour, weight: h.weight })),
    };
  }

  async lineQueue(id: string, q: { status?: 'queued' | 'scheduled'; limit?: number; cursor?: string }): Promise<QueuePage> {
    // GET /v1/lines/{id}/queue. delivered_to_device is never asked for: SMS/RCS pile up there for 72 h or more.
    const r = await call(() => this.ui.lines.queue(id, { status: q.status, limit: q.limit, cursor: q.cursor }, this.o()));
    const items = requiredList(r, 'items');
    const summary = r.summary as QueueSummaryX;
    return {
      summary: {
        total_queued: summary.total_queued,
        total_scheduled: summary.total_scheduled,
        total_delivered_to_device: summary.total_delivered_to_device,
        next_scheduled_at: stamp(summary.next_scheduled_at),
        last_scheduled_at: stamp(summary.last_scheduled_at),
        timezone: summary.timezone ?? null,
        waiting_by_reason: waitingByReason(summary.waiting_by_reason),
      },
      items: items
        .filter((i) => i.status !== 'delivered_to_device')
        .map((i) => ({
          id: i.id,
          to: i.to,
          body: i.body ?? '',
          status: i.status,
          scheduled_for: stamp(i.scheduled_for),
          schedule_reason: i.schedule_reason,
          queue_position: i.queue_position,
          is_new_contact: i.is_new_contact,
          target_activity_hour: i.target_activity_hour,
          timezone: i.timezone ?? null,
          created_at: stamp(i.created_at),
          cancellable: false, // decided by the caller: only items known to be messages
        })),
      next_cursor: r.has_more ? r.next_cursor : null,
    };
  }

  async lineReport(id: string): Promise<LineReportView> {
    // GET /v1/lines/{id}/health-score/report
    const r = await call(() => this.ui.lines.healthReport(id, this.o()));
    const items = requiredList(r, 'items');
    return { score: r.score, band: r.band, summary: r.summary, items: items.map((i) => ({ factor_id: i.factor_id, explanation: i.explanation, action: i.action })) };
  }

  async lineScoreHistory(id: string, since?: string): Promise<ScorePoint[]> {
    // GET /v1/lines/{id}/health-score (at most 30 days back)
    const r = await call(() => this.ui.lines.healthScore(id, since ? { since } : undefined, this.o()));
    return requiredList(r, 'items').map((i) => ({ hour: stamp(i.hour), score: i.score, band: i.band }));
  }

  async patchLineMetadata(id: string, metadata: Record<string, unknown>): Promise<RemoteLine> {
    // PATCH /v1/lines/{id}: anyone with the line id can read line metadata.
    // iSnap merges it: null removes a key, a key that is not sent is kept.
    const l = await call(() => this.ui.lines.patch(id, { metadata }, this.o()));
    return toRemoteLine(l as LineX);
  }

  async attention(): Promise<AttentionEntry[]> {
    // GET /v1/attention: no SDK method.
    return requiredList(await call(() => this.bg.request<{ entries?: AttentionEntry[] }>('GET', '/v1/attention')), 'entries').map(attentionEntry);
  }

  // ── chats and messages ────────────────────────────────────────────────────
  async listChats(q: ChatQuery): Promise<{ items: RemoteChat[]; next_cursor: string | null }> {
    // GET /v1/chats, paged by hand so a walk can resume. A malformed cursor restarts at page 1.
    const r = await call(() =>
      this.bg.request<CursorPage<RemoteChat>>('GET', '/v1/chats', undefined, {
        query: { line_id: q.line_id, since: q.since, health: q.health, cursor: q.cursor, limit: q.limit },
      }),
    );
    return { items: requiredList(r, 'items'), next_cursor: r.has_more ? r.next_cursor : null };
  }

  async getChat(id: string): Promise<RemoteChat | null> {
    try {
      // GET /v1/chats/{chat_id}
      return (await this.bg.chats.get(id)) as RemoteChat;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw toBackendError(err);
    }
  }

  async participants(chatId: string, at?: string): Promise<Participant[]> {
    // GET /v1/chats/{chat_id}/participants: no SDK method. A group with no recorded members returns [].
    const r = await call(() =>
      this.ui.request<{ items?: RemoteParticipant[] }>('GET', `/v1/chats/${encodeURIComponent(chatId)}/participants`, undefined, this.o({ query: { at } })),
    );
    return requiredList(r, 'items').map((p) => ({ handle: p.handle, joined_at: stamp(p.joined_at) }));
  }

  async listMessages(q: MessageQuery, opts: { interactive?: boolean } = {}): Promise<{ items: RemoteMessage[]; next_cursor: string | null }> {
    // GET /v1/messages: the same filters on every page; `contact` is in the SDK types, not in the docs; no `kind` filter (voice notes stay).
    // A background call, but for an opened or scrolled thread: a person waits for that one.
    const r = await call(() =>
      (opts.interactive ? this.ui : this.bg).request<CursorPage<MessageX>>('GET', '/v1/messages', undefined, {
        ...(opts.interactive ? this.o() : {}),
        query: {
          line_id: q.line_id,
          contact: q.contact,
          since: q.since,
          until: q.until,
          status: q.status,
          sort: q.sort,
          order: q.order,
          cursor: q.cursor,
          limit: q.limit,
        },
      }),
    );
    return { items: requiredList(r, 'items') as RemoteMessage[], next_cursor: r.has_more ? r.next_cursor : null };
  }

  async getMessage(id: string): Promise<RemoteMessage | null> {
    try {
      // GET /v1/messages/{id} (outside the 60-per-minute message budget)
      return (await this.ui.messages.get(id, this.o())) as RemoteMessage;
    } catch (err) {
      if (isNotFound(err)) return null; // normal after 72 h of retention
      throw toBackendError(err);
    }
  }

  async send(input: SendInput, idempotencyKey: string, metadata: Record<string, string>): Promise<RemoteMessage> {
    // POST /v1/messages with the draft's key: Try again reuses it, so a retry never sends twice.
    const body: SendMessageBody = {
      line_id: input.line_id,
      to: input.to,
      body: input.body || undefined,
      attachments: input.attachments?.length ? input.attachments : undefined,
      reply_to_message_id: input.reply_to_message_id,
      effect: input.effect,
      use_typing_indicator: input.use_typing_indicator,
      ignore_quiet_hours: input.ignore_quiet_hours || undefined,
      priority: input.priority || undefined,
      cancel_on_reply: input.cancel_on_reply || undefined,
      contact_origin: input.contact_origin,
      metadata, // ids only: echoed in every event, and the next owner of a line receives it
    };
    return (await call(() => this.ui.messages.send(body, this.o({ idempotencyKey })))) as RemoteMessage;
  }

  async cancel(id: string): Promise<RemoteMessage> {
    // DELETE /v1/messages/{id}. A retried successful cancel can throw 409 too_late_to_cancel: the caller re-reads.
    return (await call(() => this.ui.messages.cancel(id, this.o()))) as RemoteMessage;
  }

  async addReaction(messageId: string, type: TapbackType, key: string): Promise<void> {
    // POST /v1/messages/{id}/reactions. Keys are shared with sends on the line: never reuse a message key.
    await call(() => this.ui.messages.addReaction(messageId, { type }, this.o({ idempotencyKey: key })));
  }

  async removeReaction(messageId: string, key: string): Promise<{ removed: boolean }> {
    // DELETE /v1/messages/{id}/reactions
    const r = await call(() => this.ui.messages.removeReaction(messageId, this.o({ idempotencyKey: key })));
    return { removed: r.removed };
  }

  async markRead(chatId: string): Promise<{ readAt: string; markedCount: number }> {
    // POST /v1/chats/{chat_id}/read: sends read receipts. Not idempotent.
    const r = await call(() => this.ui.chats.markRead(chatId, {}, this.o()));
    return { readAt: r.read_at, markedCount: r.marked_count };
  }

  async typingStart(chatId: string): Promise<{ expiresAt: string }> {
    // POST /v1/chats/{chat_id}/typing
    const r = await call(() => this.ui.chats.typingStart(chatId, {}, this.o()));
    return { expiresAt: r.expires_at };
  }

  async typingStop(chatId: string): Promise<void> {
    // DELETE /v1/chats/{chat_id}/typing
    await call(() => this.ui.chats.typingStop(chatId, this.o()));
  }

  async shareContactCard(chatId: string, card: CardInput, key: string): Promise<{ messageId: string }> {
    // POST /v1/chats/{chat_id}/share-contact-card. A repeat after queueing returns 409, so no SDK retries.
    const body: ShareContactCardBody = card;
    const r = await call(() => this.ui.chats.shareContactCard(chatId, body, this.o({ idempotencyKey: key, maxRetries: 0 })));
    return { messageId: r.message_id };
  }

  async lookup(handle: string, fromLineId?: string): Promise<LookupView> {
    // POST /v1/lookup. The SDK hides the 202: branch on `pending`.
    const r: LookupResult = await call(() => this.ui.lookup.check({ handle, from_line_id: fromLineId }, this.o()));
    return { handle: r.handle, imessage: r.imessage, pending: Boolean(r.pending), retry_after: r.retry_after ?? null };
  }

  // ── files ─────────────────────────────────────────────────────────────────
  async upload(meta: { filename: string; contentType: string }, bytes: Uint8Array, key: string): Promise<{ attachmentId: string; warnings: string[] }> {
    // POST /v1/attachments, then one PUT to upload_url with no API key, by hand so the id is kept.
    const created = await call(() =>
      this.ui.attachments.create({ filename: meta.filename, content_type: meta.contentType, size_bytes: bytes.length }, this.o({ idempotencyKey: key })),
    );
    let res: Response;
    try {
      // upload_url is a secret while valid: never logged, never sent to the browser.
      res = await this.clients.rawFetch(created.upload_url, {
        method: 'PUT',
        headers: created.required_headers,
        body: bytes as unknown as BodyInit,
        signal: AbortSignal.timeout(10 * 60_000),
      });
    } catch {
      throw new BackendError({ status: 0, code: 'upload_failed', kind: 'connection' });
    }
    if (!res.ok) throw new BackendError({ status: res.status, code: 'upload_failed' });
    return { attachmentId: created.id, warnings: created.warnings ?? [] };
  }

  async getAttachment(id: string): Promise<AttachmentStatusView> {
    // GET /v1/attachments/{id}: download_url is never passed on.
    const a = await call(() => this.ui.attachments.get(id, this.o()));
    return {
      id: a.id,
      status: a.status,
      filename: a.filename,
      content_type: a.content_type,
      size_bytes: a.size_bytes,
      expires_at: stamp(a.expires_at),
      uploaded_at: stamp(a.uploaded_at),
      warnings: a.warnings ?? [],
    };
  }

  async openFile(id: string): Promise<{ body: ReadableStream<Uint8Array>; contentType: string; filename: string; size: number | null }> {
    // GET /v1/attachments/{id} for a fresh download_url (valid 15 min), then stream it.
    const a = await call(() => this.ui.attachments.get(id, this.o()));
    if (a.status !== 'ready' || !a.download_url) throw new BackendError({ status: 404, code: 'file_not_ready' });
    const res = await this.clients.rawFetch(a.download_url, { signal: AbortSignal.timeout(10 * 60_000) }).catch(() => null);
    if (!res || !res.ok || !res.body) throw new BackendError({ status: res?.status === 410 ? 410 : 502, code: res?.status === 410 ? 'attachment_expired' : 'download_failed' });
    return { body: res.body, contentType: a.content_type, filename: a.filename, size: statedLength(res) };
  }

  // ── status ────────────────────────────────────────────────────────────────
  async apiStatus(): Promise<{ status: string; version: string | null }> {
    // GET /v1/health (resolves on 503 degraded) and GET /v1/version
    const [health, version] = await Promise.all([
      this.ui.health(this.o()).catch(() => null),
      this.ui.version(this.o()).catch(() => null),
    ]);
    return { status: health?.status ?? 'unknown', version: version?.version ?? null };
  }

  async fleet(): Promise<FleetView | null> {
    // GET /v1/fleet/health: fleet figures only; rows are anonymous.
    const r = await call(() => this.ui.fleet.health(this.o()));
    const s = r.summary;
    return { median: s.median, lowest_tenth: s.lowest_tenth, back_per_100: s.back_per_100, rated: s.rated, one_way: s.one_way };
  }

  // ── events ────────────────────────────────────────────────────────────────
  onRateLimited(fn: (retryAfterS: number) => void): void {
    this.rateLimitedHook = fn;
  }

  startEvents(sink: (raw: string) => Promise<void>, onStatus: (s: EventSourceStatus) => void, ctx?: EventSourceContext): { stop(): void } {
    if (this.env.events === 'stream') {
      const stream = new StreamConsumer({
        baseUrl: this.env.baseUrl ?? 'https://api.isnap.ai',
        apiKey: this.env.apiKey,
        lineId: this.env.lineIds.length === 1 ? this.env.lineIds[0] : undefined,
        fetch: this.clients.rawFetch,
        sink,
        onStatus,
        pausedUntil: ctx?.pausedUntil,
      });
      void stream.run();
      return { stop: () => stream.stop() };
    }

    // Webhook mode: deliveries arrive at /api/webhooks/isnap; the feed catches up.
    onStatus({ state: 'opened' });
    onStatus({ state: 'live' });
    const every = Math.max(30, this.env.feedPollSeconds) * 1000;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = (ms: number) => {
      if (!stopped) timer = setTimeout(() => void poll(), timerMs(ms));
    };
    const poll = async () => {
      if (stopped || !ctx) return;
      // A poll due in a pause runs when it ends (P-57), and the interval starts again from there.
      const pause = (ctx.pausedUntil?.() ?? 0) - Date.now();
      if (pause > 0) return next(pause);
      try {
        const n = await pollFeed(this.bg, { ...ctx, sink });
        if (n > 0) log.info('feed catch-up', { count: n });
      } catch (err) {
        log.warn('feed poll failed', { code: toBackendError(err).code });
      }
      next(every);
    };
    void poll();
    return {
      stop: () => {
        stopped = true;
        clearTimeout(timer);
      },
    };
  }

  // ── webhook subscriptions ────────────────────────────────────────────────
  readonly webhooks: WebhookAdmin = {
    list: async (): Promise<WebhookView[]> => {
      // GET /v1/webhooks
      const r = await call(() => this.ui.webhooks.list(this.o()));
      return (requiredList(r, 'webhooks') as WebhookX[]).map((w) => ({
        id: w.id,
        url: w.url,
        events: w.events ?? [], // typed nullable and optional, though described as never null
        active: w.active,
        failure_count: w.failure_count ?? null,
        last_success_at: stamp(w.last_success_at),
        last_failure_at: stamp(w.last_failure_at),
      }));
    },
    deliveries: async (id: string, status?: 'pending' | 'success' | 'failed'): Promise<DeliveryView[]> => {
      // GET /v1/webhooks/{id}/deliveries. request_body_snippet is never read: it holds personal data.
      const out: DeliveryView[] = [];
      try {
        for await (const d of this.ui.webhooks.deliveries(id, { status }, this.o())) {
          out.push({
            id: d.id,
            event_type: d.event_type,
            status: d.status,
            response_status: d.response_status,
            attempt_number: d.attempt_number,
            created_at: stamp(d.created_at),
            next_retry_at: stamp(d.next_retry_at),
          });
          if (out.length >= 50) break;
        }
      } catch (err) {
        // The SDK's iterator reads page.items itself: without it, it throws a TypeError.
        throw err instanceof TypeError ? invalidResponse() : toBackendError(err);
      }
      return out;
    },
    replay: async (id: string, deliveryId: string): Promise<void> => {
      // POST /v1/webhooks/{id}/deliveries/{delivery_id}/replay. Not deduplicated by the API: no retries.
      await call(() => this.ui.webhooks.replay(id, deliveryId, this.o({ maxRetries: 0 })));
    },
    setActive: async (id: string): Promise<void> => {
      // PATCH /v1/webhooks/{id} { active: true }: ends the Inactive state only, not a suspension.
      await call(() => this.ui.webhooks.update(id, { active: true }, this.o()));
    },
  };
}

/**
 * The length of a download as the storage states it, else null (P-24). Never
 * iSnap's `size_bytes`: it can be that of the file before a conversion, and a
 * length that is too large makes the browser report a failed download. Behind
 * a Content-Encoding the header counts the packed bytes, not the body's.
 */
function statedLength(res: Response): number | null {
  const length = res.headers.get('content-encoding') ? null : res.headers.get('content-length');
  return length && /^\d+$/.test(length) ? Number(length) : null;
}

function toRemoteLine(l: LineX): RemoteLine {
  return {
    id: l.id,
    phone_number: l.phone_number,
    billing_tier: l.billing_tier,
    byod: l.byod,
    shared: l.shared,
    test_line: l.test_line,
    inbound_only: l.inbound_only,
    capabilities: l.capabilities,
    status: l.status,
    cancel_at: stamp(l.cancel_at),
    pending_variant: pendingVariant(l.pending_variant),
    metadata: l.metadata,
    health_score: l.health_score
      ? { score: l.health_score.score, band: l.health_score.band, top_factors: (l.health_score.top_factors ?? []).map((f) => ({ id: f.id, label: f.label })) }
      : null,
    protection: l.protection ?? null,
    created_at: stamp(l.created_at),
  };
}

function toQuotaView(q: QuotaSnapshot): QuotaView {
  const w = q.buckets_warning;
  return {
    line_id: q.line_id,
    new_contacts: { used: q.daily_new_contacts_used, limit: q.daily_new_contact_limit, frees_at: stamp(q.daily_new_frees_at), warning: Boolean(w?.new_contacts_at_80_percent) },
    known_contacts: { used: q.daily_known_contacts_used, limit: q.daily_known_contact_limit, frees_at: stamp(q.daily_known_frees_at), warning: Boolean(w?.known_contacts_at_80_percent) },
    messages: { used: q.daily_messages_used, limit: q.daily_total_message_limit, frees_at: stamp(q.daily_total_frees_at), warning: Boolean(w?.messages_at_80_percent) },
    hourly: { used: q.hourly_messages_used, limit: q.hourly_message_limit, frees_at: stamp(q.hourly_frees_at), warning: Boolean(w?.hourly_at_80_percent) },
    minute: { used: q.minute_messages_used, limit: q.minute_message_limit, frees_at: stamp(q.minute_frees_at), warning: Boolean(w?.minute_at_80_percent) },
    replies: { used: q.daily_replies_used, limit: q.daily_reply_limit, frees_at: stamp(q.daily_reply_frees_at) },
    priority: q.priority ? { used: q.priority.used, limit: q.priority.limit, remaining: q.priority.remaining } : null,
    cold_contacts: q.cold_contacts ? { used: q.cold_contacts.used, limit: q.cold_contacts.limit, remaining: q.cold_contacts.remaining } : null,
    warming: q.warming ? { stage: q.warming.stage, active_days: q.warming.active_days, active_days_until_warm: q.warming.active_days_until_warm } : null,
  };
}
