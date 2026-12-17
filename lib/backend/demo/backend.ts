import 'server-only';
import { createHash } from 'node:crypto';
import type {
  ChatQuery,
  DeliveryView,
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
import { isDemoNumber, isEmail, normalizeHandle } from '@/lib/phone';
import { createRng, IdMaker, type Rng } from './ids';
import { buildSeed, type DemoChat, type DemoContact, type DemoFile as SeedFile, type DemoLine, type DemoMessage, type DemoSeed } from './seed';
import { Simulator } from './simulator';
import { vcard } from './assets';

type DemoFile = SeedFile & { origin: 'upload' | 'received' | 'sent' };

/**
 * DemoBackend: a fictional iSnap that runs in this process (spec §4.4). It
 * makes no network call. It keeps its own "server" state (lines, chats,
 * messages, files), answers the InboxBackend methods with iSnap's shapes and
 * refusal codes, and drives a simulator that emits events in iSnap's exact
 * envelope. The rest of the app cannot tell it from the real API.
 *
 * Rules it enforces like iSnap does: idempotency keys per line, inbound-only
 * lines, phone-number recipients, one reaction per line per message, files
 * that must be `ready`, and refusals for any number outside the fictional
 * +1 202 555-01xx range.
 */

export interface DemoOptions {
  seed: number;
  speed: number;
  autoplay: boolean;
  failRate: number;
}

const REPLIES = [
  'Sounds good, thank you!',
  'Can we move it to 4 PM?',
  'Perfect. See you then.',
  'Got it.',
  'Could you send the details again?',
  'Thanks for the quick reply!',
  'On my way.',
  'Is there parking nearby?',
];

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function err(status: number, code: string, extra: Partial<{ retryAfter: number; issues: { path: string; code: string }[] }> = {}): BackendError {
  return new BackendError({ status, code, traceId: 'demo', requestId: 'demo', ...extra });
}

export class DemoBackend implements InboxBackend {
  readonly mode = 'demo' as const;

  private rng!: Rng;
  private ids!: IdMaker;
  private sim!: Simulator;
  private seed!: DemoSeed;
  private lines = new Map<string, DemoLine>();
  private chats = new Map<string, DemoChat>();
  private messages = new Map<string, DemoMessage>();
  private files = new Map<string, DemoFile>();
  private contacts = new Map<string, DemoContact>();
  private attentionEntries: AttentionEntry[] = [];
  private idempotency = new Map<string, { id: string; hash: string }>();
  private lookups = new Map<string, number>();
  private reactionIds = new Map<string, string>();
  private autoplayTimer: ReturnType<typeof setInterval> | null = null;
  private onStatus: ((s: EventSourceStatus) => void) | null = null;

  /** Every write call, for the demo's own tests ("one markRead per open"). */
  readonly calls: { op: string; id: string; at: string }[] = [];

  constructor(private readonly opts: DemoOptions) {
    this.reset();
  }

  /** Back to the seed. The store must be reset by the caller. */
  reset(): void {
    this.sim?.detach();
    if (this.autoplayTimer) clearInterval(this.autoplayTimer);
    this.autoplayTimer = null;
    this.rng = createRng(this.opts.seed);
    this.ids = new IdMaker(this.rng);
    this.sim = new Simulator(this.ids, this.rng, this.opts.speed);
    this.seed = buildSeed(this.ids, Date.now());
    this.lines = new Map(this.seed.lines.map((l) => [l.id, structuredClone(l)]));
    this.chats = new Map(this.seed.chats.map((c) => [c.id, structuredClone(c)]));
    this.messages = new Map(this.seed.messages.map((m) => [m.id, structuredClone(m)]));
    this.files = new Map(this.seed.files.map((f) => [f.id, { ...f, origin: 'received' as const }]));
    this.contacts = new Map(this.seed.contacts.map((c) => [normalizeHandle(c.handle), c]));
    this.attentionEntries = structuredClone(this.seed.attention);
    this.idempotency.clear();
    this.lookups.clear();
    this.reactionIds.clear();
    this.calls.length = 0;
  }

  get refs() {
    return this.seed.ref;
  }

  private record(op: string, id: string): void {
    this.calls.push({ op, id, at: new Date().toISOString() });
  }

  // ── shapes ────────────────────────────────────────────────────────────────
  private toLine(l: DemoLine): RemoteLine {
    const { health: _h, limits: _l, used: _u, timezone: _t, ...line } = l;
    return structuredClone(line);
  }

  private toChat(c: DemoChat): RemoteChat {
    const { members: _m, ...chat } = c;
    return structuredClone(chat);
  }

  private toMessage(m: DemoMessage): RemoteMessage {
    const { chat_id: _c, origin: _o, ...message } = m;
    return structuredClone(message);
  }

  private line(id: string): DemoLine {
    const l = this.lines.get(id);
    if (!l) throw err(404, 'not_found');
    return l;
  }

  private contactFor(handle: string): DemoContact | undefined {
    return this.contacts.get(normalizeHandle(handle));
  }

  private isAndroid(l: DemoLine): boolean {
    return l.billing_tier === 'rental_android' || l.billing_tier === 'byod_android';
  }

  // ── lines ─────────────────────────────────────────────────────────────────
  async checkKey(): Promise<KeyCheck> {
    return { ok: true, kind: 'demo', lines: this.lines.size };
  }

  async listLines(): Promise<RemoteLine[]> {
    return [...this.lines.values()].filter((l) => l.status === 'active' || l.status === 'reserved').map((l) => this.toLine(l));
  }

  async getLine(id: string): Promise<RemoteLine | null> {
    const l = this.lines.get(id);
    if (!l || l.shared || l.test_line) return null; // 404 for shared, test and pool lines
    return this.toLine(l);
  }

  async lineHealth(id: string): Promise<LineHealthView> {
    const l = this.line(id);
    if (l.health.kind === 'not_exposed') return { kind: 'not_exposed' };
    if (l.health.kind === 'rental') return { kind: 'rental', state: l.health.state };
    return {
      kind: 'byod',
      state: l.health.state,
      last_heartbeat_at: new Date(Date.now() - 20_000).toISOString(),
      last_offline_at: l.health.state === 'degraded' ? new Date(Date.now() - 95 * 60_000).toISOString() : null,
      apple_id_flagged: l.health.apple_id_flagged,
      bridge_version: '4.2.0',
      device_state: l.health.device_state,
      runtime_capabilities: { ...l.health.caps },
      storage_free_bytes: 48_000_000_000,
      daily_quota_remaining: l.limits.total - l.used.total,
      last_error: l.health.state === 'degraded' ? 'Messages app did not answer the last two checks.' : null,
      warnings: l.health.state === 'degraded' ? ['device_features_degraded'] : [],
    };
  }

  async lineQuota(id: string): Promise<QuotaView> {
    const l = this.line(id);
    const meter = (used: number, limit: number, window: number) => ({
      used,
      limit,
      frees_at: used >= limit ? new Date(Date.now() + window).toISOString() : null,
      warning: used >= limit * 0.8,
    });
    return {
      line_id: id,
      new_contacts: meter(l.used.new, l.limits.new, 5 * 3600_000),
      known_contacts: meter(l.used.known, l.limits.known, 5 * 3600_000),
      messages: meter(l.used.total, l.limits.total, 3 * 3600_000),
      hourly: meter(l.used.hourly, l.limits.hourly, 20 * 60_000),
      minute: meter(l.used.minute, l.limits.minute, 40_000),
      replies: { used: l.used.replies, limit: l.limits.replies, frees_at: null },
      priority: { used: 0, limit: 3, remaining: 3 },
      cold_contacts: { used: 2, limit: 20, remaining: 18 },
      warming: { stage: 'warm', active_days: 41, active_days_until_warm: null },
    };
  }

  async lineConfig(id: string): Promise<LineConfigView> {
    const l = this.line(id);
    const curve = Array.from({ length: 24 }, (_, hour) => ({ hour, weight: hour >= 9 && hour <= 19 ? 1 : hour >= 7 && hour <= 21 ? 0.4 : 0 }));
    return {
      quota_overflow_behavior: l.id === this.seed.ref.lines.byodMac ? 'drop' : 'queue',
      timezone: l.timezone,
      default_use_typing_indicator: !this.isAndroid(l),
      reply_window_hours: 24,
      activity_curve: curve,
    };
  }

  async lineQueue(id: string, q: { status?: 'queued' | 'scheduled'; limit?: number; cursor?: string }): Promise<QueuePage> {
    const l = this.line(id);
    const waiting = [...this.messages.values()].filter(
      (m) => m.line_id === id && m.direction === 'outbound' && (m.status === 'queued' || m.status === 'scheduled'),
    );
    const items = waiting
      .filter((m) => !q.status || m.status === q.status)
      .sort((a, b) => (a.scheduled_for ?? a.created_at).localeCompare(b.scheduled_for ?? b.created_at))
      .map((m, i) => ({
        id: m.id,
        to: m.to,
        body: m.body ?? '',
        status: m.status,
        scheduled_for: m.scheduled_for ?? m.created_at,
        schedule_reason: m.schedule_reason,
        queue_position: i,
        is_new_contact: false,
        target_activity_hour: m.schedule_reason === 'quiet_hours' ? 9 : null,
        timezone: m.schedule_reason === 'quiet_hours' ? 'America/Los_Angeles' : l.timezone,
        created_at: m.created_at,
        cancellable: false,
      }));
    const scheduled = waiting.filter((m) => m.status === 'scheduled');
    const times = scheduled.map((m) => m.scheduled_for).filter((t): t is string => Boolean(t)).sort();
    const byReason: Record<string, number> = {};
    for (const m of scheduled) byReason[m.schedule_reason ?? 'unknown'] = (byReason[m.schedule_reason ?? 'unknown'] ?? 0) + 1;
    return {
      summary: {
        total_queued: waiting.filter((m) => m.status === 'queued').length,
        total_scheduled: scheduled.length,
        total_delivered_to_device: 0,
        next_scheduled_at: times[0] ?? null,
        last_scheduled_at: times.at(-1) ?? null,
        timezone: l.timezone,
        waiting_by_reason: byReason,
      },
      items: items.slice(0, q.limit ?? 50),
      next_cursor: null,
    };
  }

  async lineReport(id: string): Promise<LineReportView> {
    const l = this.line(id);
    const score = l.health_score?.score ?? null;
    if (l.id === this.seed.ref.lines.byodMac) {
      return {
        score,
        band: 'medium',
        summary: 'Some device features are not working reliably.',
        items: [
          { factor_id: 'private_api_attention', explanation: 'Reactions, read receipts and effects failed on the Mac in the last hour.', action: 'Restart Messages on the Mac and check it is signed in.' },
          { factor_id: 'quota_headroom', explanation: 'The line used 83% of its daily messages.', action: 'Spread sends over the day.' },
        ],
      };
    }
    return { score, band: l.health_score?.band ?? 'unknown', summary: 'Nothing needs attention.', items: [] };
  }

  async lineScoreHistory(id: string): Promise<ScorePoint[]> {
    const l = this.line(id);
    const base = l.health_score?.score ?? 20;
    return Array.from({ length: 30 }, (_, i) => {
      const score = Math.max(0, Math.min(100, Math.round(base - 8 + ((i * 7) % 13) + (i > 24 ? 6 : 0))));
      return { hour: new Date(Date.now() - (29 - i) * 24 * 3600_000).toISOString(), score, band: score >= 70 ? 'high' : score >= 40 ? 'medium' : 'low' };
    });
  }

  async setLineLabel(id: string, label: string | null): Promise<RemoteLine> {
    const l = this.line(id);
    const metadata = { ...(l.metadata ?? {}) };
    if (label) metadata.inbox_label = label;
    else delete metadata.inbox_label;
    l.metadata = Object.keys(metadata).length > 0 ? metadata : null;
    this.record('lines.patch', id);
    return this.toLine(l);
  }

  async attention(): Promise<AttentionEntry[]> {
    return structuredClone(this.attentionEntries);
  }

  // ── chats and messages ────────────────────────────────────────────────────
  async listChats(q: ChatQuery): Promise<{ items: RemoteChat[]; next_cursor: string | null }> {
    const health = q.health ? q.health.split(',') : null;
    const all = [...this.chats.values()]
      .filter((c) => !q.line_id || c.line_id === q.line_id)
      .filter((c) => !q.since || c.last_message_at >= q.since)
      .filter((c) => !health || (c.health !== null && c.health !== undefined && health.includes(c.health.status)))
      .sort((a, b) => b.last_message_at.localeCompare(a.last_message_at) || b.id.localeCompare(a.id));
    const offset = q.cursor ? Number(Buffer.from(q.cursor, 'base64url').toString()) || 0 : 0;
    const limit = q.limit ?? 20;
    const items = all.slice(offset, offset + limit).map((c) => this.toChat(c));
    const next = offset + limit < all.length ? Buffer.from(String(offset + limit)).toString('base64url') : null;
    return { items, next_cursor: next };
  }

  async getChat(id: string): Promise<RemoteChat | null> {
    const c = this.chats.get(id);
    return c ? this.toChat(c) : null;
  }

  async participants(chatId: string): Promise<Participant[]> {
    const c = this.chats.get(chatId);
    if (!c) throw err(404, 'not_found');
    const joined = new Date(Date.now() - 14 * 24 * 3600_000).toISOString();
    return c.members.map((handle) => ({ handle, joined_at: joined }));
  }

  async listMessages(q: MessageQuery): Promise<{ items: RemoteMessage[]; next_cursor: string | null }> {
    const contact = q.contact ? normalizeHandle(q.contact) : null;
    const bySchedule = q.sort === 'scheduled_for';
    const order = q.order ?? (bySchedule ? 'asc' : 'desc');
    const key = (m: DemoMessage) => (bySchedule ? (m.scheduled_for ?? '') : m.created_at);
    const all = [...this.messages.values()]
      .filter((m) => !q.line_id || m.line_id === q.line_id)
      .filter((m) => !contact || normalizeHandle(m.direction === 'inbound' ? m.from : m.to) === contact)
      .filter((m) => !q.since || m.created_at >= q.since)
      .filter((m) => !q.until || m.created_at <= q.until)
      .filter((m) => !q.status || m.status === q.status)
      .filter((m) => !bySchedule || m.scheduled_for !== null)
      .sort((a, b) => (order === 'asc' ? key(a).localeCompare(key(b)) : key(b).localeCompare(key(a))) || a.id.localeCompare(b.id));
    const offset = q.cursor ? Number(Buffer.from(q.cursor, 'base64url').toString()) || 0 : 0;
    const limit = q.limit ?? 25;
    const items = all.slice(offset, offset + limit).map((m) => this.toMessage(m));
    const next = offset + limit < all.length ? Buffer.from(String(offset + limit)).toString('base64url') : null;
    return { items, next_cursor: next };
  }

  async getMessage(id: string): Promise<RemoteMessage | null> {
    const m = this.messages.get(id);
    return m ? this.toMessage(m) : null;
  }

  async send(input: SendInput, key: string, metadata: Record<string, string>): Promise<RemoteMessage> {
    const l = this.line(input.line_id);
    if (l.status !== 'active') throw err(403, 'line_not_active');
    if (isEmail(input.to)) throw err(400, 'bad_request');
    const to = normalizeHandle(input.to);
    // The demo never accepts a destination outside the fictional range.
    if (!isDemoNumber(to)) throw err(400, 'bad_request');
    const body = input.body ?? '';
    if (body.length > 5000) throw err(400, 'validation_failed', { issues: [{ path: 'body', code: 'too_big' }] });
    const attachments = input.attachments ?? [];
    if (!body && attachments.length === 0) throw err(400, 'validation_failed', { issues: [{ path: 'body', code: 'required' }] });
    if (new Set(attachments).size !== attachments.length) throw err(500, 'internal_error');

    const hash = sha(JSON.stringify({ ...input, to }));
    const idem = this.idempotency.get(`${l.id}:${key}`);
    if (idem) {
      if (idem.hash !== hash) throw err(409, 'idempotency_conflict');
      return this.toMessage(this.messages.get(idem.id)!);
    }

    if (l.inbound_only && !this.contactWrote(l.id, to)) throw err(403, 'outbound_first_forbidden');
    if (input.reply_to_message_id) {
      const parent = this.messages.get(input.reply_to_message_id);
      if (!parent) throw err(404, 'not_found');
      if (parent.line_id !== l.id) throw err(422, 'reply_to_cross_line');
    }
    const files: DemoFile[] = [];
    for (const id of attachments) {
      const f = this.files.get(id);
      if (!f || f.origin === 'received') throw err(404, 'not_found');
      if (f.status === 'ready') files.push(f); // a file that is not ready is silently left out
    }

    const contact = this.contactFor(to);
    let chat = [...this.chats.values()].find((c) => c.line_id === l.id && !c.is_group && normalizeHandle(c.contact_handle) === to);
    const isNew = !chat || !this.contactWrote(l.id, to);
    const now = new Date().toISOString();
    if (!chat) {
      chat = {
        id: this.ids.id('chat'),
        line_id: l.id,
        contact_handle: to,
        is_group: false,
        member_count: null,
        outbound_number: l.shared ? '+12025550191' : null,
        last_message_at: now,
        health: { status: 'healthy', reason: null, unanswered_outbound: 0, last_inbound_at: null, last_outbound_at: null },
        members: [to],
      };
      this.chats.set(chat.id, chat);
    }
    const held = Boolean(contact?.night) && !input.ignore_quiet_hours && !l.shared;
    const lastInbound = chat.health?.last_inbound_at ?? null;
    const replyLane = Boolean(lastInbound && Date.now() - Date.parse(lastInbound) < 24 * 3600_000);
    const m: DemoMessage = {
      id: this.ids.id('msg'),
      line_id: l.id,
      chat_id: chat.id,
      origin: 'api',
      direction: 'outbound',
      kind: !body && files.length === 1 && files[0]!.content_type.startsWith('audio/') ? 'voice' : 'message',
      to,
      from: chat.outbound_number ?? l.phone_number,
      body: body || null,
      channel: 'auto',
      service: null,
      status: held ? 'scheduled' : 'queued',
      effect: input.effect ?? null,
      reply_to_message_id: input.reply_to_message_id ?? null,
      use_typing_indicator: this.isAndroid(l) ? false : (input.use_typing_indicator ?? !this.isAndroid(l)) && !isNew,
      metadata,
      system: false,
      attachments: files.map((f) => ({ id: f.id, content_type: f.content_type, filename: f.filename, size_bytes: f.size_bytes, duration_ms: f.duration_ms })),
      reactions: [],
      scheduled_for: held ? new Date(Date.now() + 7 * 3600_000).toISOString() : now,
      schedule_reason: held ? 'quiet_hours' : null,
      reply_lane: replyLane,
      priority: Boolean(input.priority),
      ignore_quiet_hours: Boolean(input.ignore_quiet_hours),
      cancel_on_reply: Boolean(input.cancel_on_reply),
      queue_info: {
        queue_position: held ? 1 : 0,
        is_new_contact: isNew,
        daily_new_contacts_used: l.used.new,
        daily_new_contact_limit: l.limits.new,
        daily_known_contacts_used: l.used.known,
        daily_known_contact_limit: l.limits.known,
        daily_messages_used: l.used.total,
        daily_total_message_limit: l.limits.total,
        reply_lane: replyLane,
        daily_replies_used: l.used.replies,
        daily_reply_limit: l.limits.replies,
        messages_ahead_in_queue: held ? 1 : 0,
        target_activity_hour: held ? 9 : undefined,
        next_slot_available_at: held ? new Date(Date.now() + 7 * 3600_000).toISOString() : now,
      },
      created_at: now,
      queued_at: now,
      sent_at: null,
      delivered_at: null,
      read_at: null,
      failed_at: null,
      cancelled_at: null,
      error_code: null,
      error_message: null,
    };
    this.messages.set(m.id, m);
    this.idempotency.set(`${l.id}:${key}`, { id: m.id, hash });
    for (const f of files) f.origin = 'sent';
    chat.last_message_at = now;
    if (chat.health) chat.health = { ...chat.health, last_outbound_at: now };
    l.used.total += 1;
    l.used.hourly += 1;
    l.used.minute += 1;
    if (replyLane) l.used.replies += 1;
    if (isNew) l.used.new += 1;
    else l.used.known += 1;
    this.record('messages.send', m.id);

    const snapshot = this.toMessage(m);
    this.sim.after(60, () => void this.emitMessage(held ? 'message.scheduled' : 'message.queued', m));
    if (!held) this.progress(m, l, contact);
    return { ...snapshot };
  }

  private contactWrote(lineId: string, handle: string): boolean {
    const h = normalizeHandle(handle);
    return [...this.messages.values()].some((m) => m.line_id === lineId && m.direction === 'inbound' && normalizeHandle(m.from) === h);
  }

  /** The simulated device: sent, delivered, read; or a fallback; or a failure. */
  private progress(m: DemoMessage, l: DemoLine, contact: DemoContact | undefined): void {
    const uses = contact?.uses ?? 'iMessage';
    const smsOnly = uses !== 'iMessage';
    const noSms = l.health.kind === 'byod' && l.health.caps.sms_fallback !== 'active';
    const still = () => m.status === 'queued' || m.status === 'scheduled' || m.status === 'sent' || m.status === 'delivered';

    const fail = (code: string | null) => {
      if (!still()) return;
      Object.assign(m, { status: 'failed', failed_at: new Date().toISOString(), error_code: code, error_message: code ? 'The line could not send it.' : null });
      void this.emitMessage('message.failed', m);
    };

    if (!this.isAndroid(l) && smsOnly && noSms) {
      // A BYOD Mac without SMS cannot reach this contact. The docs do not give
      // the error_code for this case; the demo uses null.
      this.sim.after(1500, () => fail(null));
      return;
    }
    if (this.rng() < this.opts.failRate) {
      this.sim.after(1500, () => fail(this.rng() < 0.5 ? null : 'carrier_unavailable'));
      return;
    }

    const service = this.isAndroid(l) ? (uses === 'RCS' ? 'RCS' : 'SMS') : smsOnly ? uses : 'iMessage';
    const sent = () => {
      if (!still()) return;
      Object.assign(m, { status: m.status === 'delivered' ? 'delivered' : 'sent', sent_at: new Date().toISOString(), service });
      void this.emitMessage('message.sent', m);
    };

    if (service !== 'iMessage') {
      // SMS and RCS stop at sent. On an iMessage line the same device report
      // also says which service the device fell to.
      this.sim.after(1500, () => {
        if (!still()) return;
        if (!this.isAndroid(l)) {
          void this.sim.emit(
            'message.fallback_triggered',
            { message: this.toMessage({ ...m, service }), fallback_service: service, triggered_at: new Date().toISOString() },
            m.metadata,
            l.metadata,
          );
          if (this.rng() < this.opts.failRate * 2) {
            fail(null); // the fallback attempt failed
            return;
          }
        }
        sent();
      });
      this.maybeReply(m, 5000);
      return;
    }

    const deliveredFirst = this.rng() < 0.15; // adversarial order: delivered before sent
    const delivered = () => {
      if (!still()) return;
      Object.assign(m, { status: m.status === 'read' ? 'read' : 'delivered', delivered_at: new Date().toISOString(), service });
      void this.emitMessage('message.delivered', m);
    };
    this.sim.after(deliveredFirst ? 1500 : 1500, deliveredFirst ? delivered : sent);
    this.sim.after(deliveredFirst ? 1700 : 2500, deliveredFirst ? sent : delivered);
    const receipts = !(l.health.kind === 'byod' && l.health.caps.read_receipts_in !== 'active');
    if (receipts) {
      this.sim.after(4000, () => {
        if (!still()) return;
        Object.assign(m, { status: 'read', read_at: new Date().toISOString(), service });
        void this.emitMessage('message.read', m);
      });
    }
    this.maybeReply(m, 6500);
  }

  private maybeReply(m: DemoMessage, delay: number): void {
    if (!this.opts.autoplay || !m.chat_id) return;
    const chatId = m.chat_id;
    this.sim.after(delay, () => void this.simulateInbound(chatId));
  }

  private emitMessage(type: string, m: DemoMessage, extra: Record<string, unknown> = {}): Promise<void> {
    const l = this.lines.get(m.line_id);
    return this.sim.emit(type, { message: this.toMessage(m), ...extra }, m.metadata, l?.metadata ?? null);
  }

  async cancel(id: string): Promise<RemoteMessage> {
    const m = this.messages.get(id);
    if (!m) throw err(404, 'not_found');
    if (m.status !== 'queued' && m.status !== 'scheduled') throw err(409, 'too_late_to_cancel');
    Object.assign(m, { status: 'cancelled', cancelled_at: new Date().toISOString() });
    this.record('messages.cancel', id);
    this.sim.after(50, () => void this.emitMessage('message.cancelled', m));
    return this.toMessage(m);
  }

  async addReaction(messageId: string, type: TapbackType): Promise<void> {
    const m = this.messages.get(messageId);
    if (!m) throw err(404, 'not_found');
    if (m.service !== 'iMessage') throw err(422, 'sms_reactions_not_supported');
    if (m.attachments.length > 1) throw err(422, 'multi_attachment_reaction');
    if (m.direction === 'outbound' && (m.origin === 'device' || !['sent', 'delivered', 'read'].includes(m.status))) {
      throw err(422, 'parent_not_yet_acked');
    }
    const l = this.line(m.line_id);
    this.record('messages.addReaction', messageId);
    // A BYOD Mac whose reactions are degraded accepts the request and never
    // reports it: no event, the reaction stays pending.
    if (l.health.kind === 'byod' && l.health.caps.reactions_out !== 'active') return;
    const reactionId = this.reactionIds.get(messageId) ?? this.ids.id('rxn');
    this.reactionIds.set(messageId, reactionId);
    m.reactions = m.reactions.filter((r) => r.direction !== 'outbound');
    const created = new Date().toISOString();
    m.reactions.push({ reaction_type: type, reaction_emoji: null, from_handle: l.phone_number, direction: 'outbound', created_at: created });
    this.sim.after(700, () =>
      void this.sim.emit(
        'reaction.added',
        { parent_message_id: messageId, reaction_id: reactionId, reaction_type: type, reaction_emoji: null, line_id: l.id, direction: 'outbound', actor_handle: l.phone_number, added_at: created },
        m.metadata,
        l.metadata,
      ),
    );
  }

  async removeReaction(messageId: string): Promise<{ removed: boolean }> {
    const m = this.messages.get(messageId);
    if (!m) throw err(404, 'not_found');
    const l = this.line(m.line_id);
    const ours = m.reactions.find((r) => r.direction === 'outbound');
    this.record('messages.removeReaction', messageId);
    if (!ours) return { removed: false };
    m.reactions = m.reactions.filter((r) => r.direction !== 'outbound');
    const reactionId = this.reactionIds.get(messageId) ?? this.ids.id('rxn');
    this.sim.after(500, () =>
      void this.sim.emit(
        'reaction.removed',
        { parent_message_id: messageId, reaction_id: reactionId, reaction_type: ours.reaction_type, reaction_emoji: null, line_id: l.id, direction: 'outbound', actor_handle: l.phone_number, removed_at: new Date().toISOString() },
        m.metadata,
        l.metadata,
      ),
    );
    return { removed: true };
  }

  async markRead(chatId: string): Promise<{ readAt: string; markedCount: number }> {
    const c = this.chats.get(chatId);
    if (!c) throw err(404, 'not_found');
    this.record('chats.markRead', chatId);
    if (isEmail(c.contact_handle)) throw err(422, 'unsupported_handle');
    const readAt = new Date().toISOString();
    const unread = [...this.messages.values()].filter((m) => m.chat_id === chatId && m.direction === 'inbound' && !m.read_at);
    for (const m of unread) {
      m.read_at = readAt;
      this.sim.after(30, () => void this.emitMessage('message.read', m, { chat_id: chatId }));
    }
    return { readAt, markedCount: unread.length };
  }

  async typingStart(chatId: string): Promise<{ expiresAt: string }> {
    const c = this.chats.get(chatId);
    if (!c) throw err(404, 'not_found');
    if (c.is_group) throw err(422, 'unsupported_handle');
    this.record('chats.typingStart', chatId);
    return { expiresAt: new Date(Date.now() + 15_000).toISOString() };
  }

  async typingStop(chatId: string): Promise<void> {
    if (!this.chats.has(chatId)) throw err(404, 'not_found');
    this.record('chats.typingStop', chatId);
  }

  async shareContactCard(chatId: string, card: CardInput, key: string): Promise<{ messageId: string }> {
    const c = this.chats.get(chatId);
    if (!c) throw err(404, 'not_found');
    if (this.idempotency.has(`card:${key}`)) throw err(409, 'idempotency_conflict');
    if (!card.first_name || !(card.phone_numbers?.length || card.emails?.length || card.organization)) {
      throw err(400, 'validation_failed', { issues: [{ path: 'first_name', code: 'required' }] });
    }
    const bytes = vcard(card);
    const now = new Date();
    const file: DemoFile = {
      id: this.ids.id('att'),
      filename: `${card.first_name}.vcf`,
      content_type: 'text/vcard',
      size_bytes: bytes.length,
      duration_ms: null,
      bytes,
      status: 'ready',
      created_at: now.toISOString(),
      uploaded_at: now.toISOString(),
      expires_at: new Date(now.getTime() + 72 * 3600_000).toISOString(),
      warnings: [],
      origin: 'sent',
    };
    this.files.set(file.id, file);
    const sent = await this.send({ line_id: c.line_id, to: c.contact_handle, attachments: [file.id], ignore_quiet_hours: card.ignore_quiet_hours }, `card-${key}`, {});
    this.idempotency.set(`card:${key}`, { id: sent.id, hash: '' });
    this.record('chats.shareContactCard', chatId);
    return { messageId: sent.id };
  }

  async lookup(handle: string, fromLineId?: string): Promise<LookupView> {
    this.record('lookup.check', fromLineId ?? '');
    const h = normalizeHandle(handle);
    const known = this.contactFor(h);
    if (known) return { handle: h, imessage: known.uses === 'iMessage', pending: false, retry_after: null };
    if (isEmail(h) || !isDemoNumber(h)) return { handle: h, imessage: null, pending: false, retry_after: null };
    const tries = (this.lookups.get(h) ?? 0) + 1;
    this.lookups.set(h, tries);
    if (tries === 1) return { handle: h, imessage: null, pending: true, retry_after: 2 };
    return { handle: h, imessage: Number(h.at(-1)) % 2 === 0, pending: false, retry_after: null };
  }

  // ── files ─────────────────────────────────────────────────────────────────
  async upload(meta: { filename: string; contentType: string }, bytes: Uint8Array, key: string): Promise<{ attachmentId: string; warnings: string[] }> {
    const existing = this.idempotency.get(`att:${key}`);
    if (existing) return { attachmentId: existing.id, warnings: this.files.get(existing.id)?.warnings ?? [] };
    const now = new Date();
    const warnings = bytes.length > 100_000_000 ? ['large_attachment_may_delay_delivery'] : [];
    const audio = meta.contentType.startsWith('audio/');
    const f: DemoFile = {
      id: this.ids.id('att'),
      filename: meta.filename,
      content_type: meta.contentType,
      size_bytes: bytes.length,
      duration_ms: null,
      bytes,
      status: 'uploading',
      created_at: now.toISOString(),
      uploaded_at: null,
      expires_at: new Date(now.getTime() + 72 * 3600_000).toISOString(),
      warnings,
      origin: 'upload',
    };
    this.files.set(f.id, f);
    this.idempotency.set(`att:${key}`, { id: f.id, hash: '' });
    this.record('attachments.create', f.id);
    this.sim.after(1500, () => {
      f.uploaded_at = new Date().toISOString();
      if (audio && bytes.length > 52_428_800) f.status = 'failed';
      else if (audio) {
        f.status = 'transcoding';
        this.sim.after(1500, () => {
          f.status = 'ready';
          f.content_type = 'audio/mp4';
          f.duration_ms = 4200;
        });
      } else f.status = 'ready';
    });
    return { attachmentId: f.id, warnings };
  }

  async getAttachment(id: string): Promise<AttachmentStatusView> {
    const f = this.files.get(id);
    if (!f) throw err(404, 'not_found');
    return {
      id: f.id,
      status: f.status,
      filename: f.filename,
      content_type: f.content_type,
      size_bytes: f.size_bytes,
      expires_at: f.expires_at,
      uploaded_at: f.uploaded_at,
      warnings: f.warnings,
    };
  }

  async openFile(id: string): Promise<{ body: ReadableStream<Uint8Array>; contentType: string; filename: string; size: number | null }> {
    const f = this.files.get(id);
    if (!f || !f.bytes) throw err(404, 'not_found');
    if (Date.parse(f.expires_at) < Date.now()) throw err(410, 'attachment_expired');
    if (f.status !== 'ready') throw err(404, 'not_found');
    const bytes = f.bytes;
    return {
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      contentType: f.content_type,
      filename: f.filename,
      size: bytes.length,
    };
  }

  // ── status ────────────────────────────────────────────────────────────────
  async apiStatus(): Promise<{ status: string; version: string | null }> {
    return { status: 'ok', version: 'demo' };
  }

  async fleet(): Promise<FleetView | null> {
    return { median: 23, lowest_tenth: 6, back_per_100: 31, rated: 1180, one_way: 140 };
  }

  // ── events ────────────────────────────────────────────────────────────────
  startEvents(sink: (raw: string) => Promise<void>, onStatus: (s: EventSourceStatus) => void): { stop(): void } {
    this.sim.attach(sink);
    this.onStatus = onStatus;
    void this.replaySeed().then(() => {
      onStatus({ state: 'opened' });
      onStatus({ state: 'live' });
    });
    if (this.opts.autoplay) {
      this.autoplayTimer = setInterval(() => {
        const candidates = [...this.chats.values()].filter((c) => !isEmail(c.contact_handle));
        const pick = candidates[Math.floor(this.rng() * candidates.length)];
        if (pick) void this.simulateInbound(pick.id);
      }, 45_000 / this.opts.speed);
    }
    return {
      stop: () => {
        this.sim.detach();
        if (this.autoplayTimer) clearInterval(this.autoplayTimer);
        this.autoplayTimer = null;
      },
    };
  }

  /**
   * What the inbox would have received live before the demo opened: the
   * newest inbound message of each chat (which carries the contact's name and
   * the chat id), our own earlier mark-reads, a message typed on a line's
   * device, and a released shared-line binding.
   */
  private async replaySeed(): Promise<void> {
    const unreadChats = new Set(['+12025550110', '+12025550113', '+12025550121', '+12025550119'].map(normalizeHandle));
    const newestInbound = new Map<string, DemoMessage>();
    for (const m of this.messages.values()) {
      if (m.direction !== 'inbound' || !m.chat_id) continue;
      const prev = newestInbound.get(m.chat_id);
      if (!prev || prev.created_at < m.created_at) newestInbound.set(m.chat_id, m);
    }
    // Every inbound message of a group (only events place group messages) and
    // the newest inbound message of each 1:1 chat.
    const replay = [...this.messages.values()].filter(
      (m) => m.direction === 'inbound' && m.chat_id && (this.chats.get(m.chat_id)?.is_group || newestInbound.get(m.chat_id) === m),
    );
    replay.sort((a, b) => a.created_at.localeCompare(b.created_at));
    for (const m of replay) await this.emitReceived(m);

    for (const [chatId, m] of newestInbound) {
      const chat = this.chats.get(chatId);
      if (!chat || unreadChats.has(normalizeHandle(chat.contact_handle))) continue;
      m.read_at = m.created_at;
      await this.emitMessage('message.read', m, { chat_id: chatId });
    }

    const quinn = [...this.chats.values()].find((c) => c.contact_handle === '+12025550118');
    if (quinn) {
      const l = this.line(quinn.line_id);
      const created = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
      const typed: DemoMessage = {
        ...structuredClone([...this.messages.values()].find((m) => m.chat_id === quinn.id && m.direction === 'outbound')!),
        id: this.ids.id('msg'),
        body: 'Typed on the Mac: running a few minutes behind.',
        status: 'delivered',
        origin: 'device',
        created_at: created,
        queued_at: null,
        sent_at: created,
        delivered_at: created,
        read_at: null,
        metadata: null,
        reactions: [],
      };
      this.messages.set(typed.id, typed);
      quinn.last_message_at = created > quinn.last_message_at ? created : quinn.last_message_at;
      await this.sim.emit('message.sent', { message: this.toMessage(typed), chat_id: quinn.id, origin: 'device' }, null, l.metadata);
    }

    const released = [...this.chats.values()].find((c) => c.contact_handle === this.seed.ref.releasedContact);
    if (released) {
      await this.sim.emit(
        'binding.released',
        { line_id: released.line_id, contact_handle: released.contact_handle, outbound_number: released.outbound_number, released_at: new Date().toISOString(), reason: 'inactivity' },
        null,
        null,
      );
    }
  }

  private emitReceived(m: DemoMessage): Promise<void> {
    const contact = this.contactFor(m.from);
    return this.emitMessage('message.received', m, {
      chat_id: m.chat_id,
      contact_name: contact?.name ?? null,
      received_at: m.created_at,
    });
  }

  /** A contact writes (demo control, autoplay, and replies after a send). */
  async simulateInbound(chatId: string): Promise<{ messageId: string } | null> {
    const c = this.chats.get(chatId);
    if (!c) return null;
    const l = this.line(c.line_id);
    const from = c.is_group ? c.members[Math.floor(this.rng() * c.members.length)]! : c.contact_handle;
    const contact = this.contactFor(from);
    const service = this.isAndroid(l) ? (contact?.uses === 'RCS' ? 'RCS' : 'SMS') : contact?.uses === 'iMessage' || !contact ? 'iMessage' : contact.uses;
    const typingIn = this.isAndroid(l) || (l.health.kind === 'byod' && l.health.caps.typing_in === 'active');
    const now = () => new Date().toISOString();
    const m: DemoMessage = {
      id: this.ids.id('msg'),
      line_id: l.id,
      chat_id: c.id,
      origin: 'api',
      direction: 'inbound',
      kind: 'message',
      to: c.outbound_number ?? l.phone_number,
      from,
      body: REPLIES[Math.floor(this.rng() * REPLIES.length)]!,
      channel: 'auto',
      service,
      status: 'delivered',
      effect: null,
      reply_to_message_id: null,
      use_typing_indicator: false,
      metadata: null,
      system: false,
      attachments: [],
      reactions: [],
      scheduled_for: null,
      schedule_reason: null,
      reply_lane: false,
      priority: false,
      ignore_quiet_hours: false,
      cancel_on_reply: false,
      queue_info: null,
      created_at: now(),
      queued_at: null,
      sent_at: null,
      delivered_at: now(),
      read_at: null,
      failed_at: null,
      cancelled_at: null,
      error_code: null,
      error_message: null,
    };
    const deliver = () => {
      m.created_at = now();
      m.delivered_at = m.created_at;
      this.messages.set(m.id, m);
      c.last_message_at = m.created_at;
      if (c.health) c.health = { ...c.health, last_inbound_at: m.created_at, unanswered_outbound: 0, status: c.health.status === 'opted_out' ? 'opted_out' : 'healthy' };
      void this.emitReceived(m);
      // Sometimes the contact also reacts to our last message.
      const ours = [...this.messages.values()]
        .filter((x) => x.chat_id === c.id && x.direction === 'outbound' && x.service === 'iMessage' && ['sent', 'delivered', 'read'].includes(x.status))
        .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
      if (ours && service === 'iMessage' && this.rng() < 0.3) {
        ours.reactions = ours.reactions.filter((r) => r.direction !== 'inbound' || r.from_handle !== from);
        ours.reactions.push({ reaction_type: 'like', reaction_emoji: null, from_handle: from, direction: 'inbound', created_at: now() });
        void this.sim.emit(
          'reaction.received',
          { parent_message_id: ours.id, reaction_id: this.ids.id('rxn'), reaction_type: 'like', reaction_emoji: null, line_id: l.id, direction: 'inbound', from_handle: from, received_at: now() },
          ours.metadata,
          l.metadata,
        );
      }
    };
    if (typingIn && !c.is_group) {
      // iMessage lines never send typing events; Android lines (and BYOD lines
      // with typing_in active) do.
      void this.sim.emit('typing_indicator.started', { chat_id: c.id, line_id: l.id, from_handle: from, started_at: now() }, null, l.metadata);
      this.sim.after(2500, () => {
        void this.sim.emit('typing_indicator.stopped', { chat_id: c.id, line_id: l.id, from_handle: from, stopped_at: now() }, null, l.metadata);
        deliver();
      });
    } else deliver();
    return { messageId: m.id };
  }

  // ── webhook subscriptions (fictional rows) ────────────────────────────────
  readonly webhooks: WebhookAdmin = {
    list: async (): Promise<WebhookView[]> => [
      {
        id: 'wh_DemoSubscription0000000001',
        url: 'https://inbox.example.com/api/webhooks/isnap',
        events: ['message.*', 'reaction.*', 'typing_indicator.*', 'line.*', 'binding.released', 'pre_order.fulfilled', 'pool.member_added'],
        active: true,
        failure_count: 0,
        last_success_at: new Date(Date.now() - 4 * 60_000).toISOString(),
        last_failure_at: new Date(Date.now() - 26 * 3600_000).toISOString(),
      },
    ],
    deliveries: async (): Promise<DeliveryView[]> => [
      {
        id: 'dlv_DemoDelivery00000000000001',
        event_type: 'message.received',
        status: 'failed',
        response_status: 503,
        attempt_number: 6,
        created_at: new Date(Date.now() - 26 * 3600_000).toISOString(),
        next_retry_at: null,
      },
    ],
    replay: async (_id: string, deliveryId: string) => {
      this.record('webhooks.replay', deliveryId);
    },
    setActive: async (id: string) => {
      this.record('webhooks.update', id);
    },
  };
}
