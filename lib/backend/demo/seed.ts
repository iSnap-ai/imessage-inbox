import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { RemoteChat, RemoteLine, RemoteMessage } from '@/lib/backend/types';
import type { AttentionEntry, CapabilityState, LineReportView } from '@/lib/view';
import type { IdMaker } from './ids';

/**
 * Demo seed: a loader of kit/demo/fixtures.json, the demo data every version
 * of this inbox shares (kit/demo/BEHAVIOUR.md describes the format). Every
 * name is invented, every number is in +1 202 555-0100 to 0199, and emails
 * use example.com. Ids are drawn in file order: lines, then each chat
 * followed by its messages (a message's files just before it).
 */

export type Uses = 'iMessage' | 'SMS' | 'RCS';

export interface DemoContact {
  handle: string;
  name: string | null;
  uses: Uses;
  /** Sends to this contact are held for quiet hours in their time. */
  night?: boolean;
}

/** Times are absolute (ISO) except where they count from each call: these keep the relative form. */
export type Rel = { ago?: number; in?: number; ago_s?: number; next_local_hour?: number; time_zone?: string } | null;

export interface DemoLine extends RemoteLine {
  health:
    | { kind: 'byod'; state: string; device_state: string; caps: Record<string, CapabilityState>; apple_id_flagged: boolean }
    | { kind: 'rental'; state: string }
    | { kind: 'not_exposed' };
  limits: { new: number; known: number; total: number; hourly: number; minute: number; replies: number };
  used: { new: number; known: number; total: number; hourly: number; minute: number; replies: number };
  timezone: string;
  extra: {
    byod: { last_heartbeat_at: Rel; last_offline_at: Rel; bridge_version: string; storage_free_bytes: number; last_error: string | null; warnings: string[] } | null;
    config: { quota_overflow_behavior: string; default_use_typing_indicator: boolean; reply_window_hours: number | null };
    report: Omit<LineReportView, 'score'>;
    scoreHistory: { score: number; band: string }[];
    newChatOutboundNumber: string | null;
  };
}

export interface DemoChat extends RemoteChat {
  members: string[]; // group members, or the one contact
}

export interface DemoMessage extends RemoteMessage {
  chat_id: string | null; // what message.received would carry
  origin: 'api' | 'device';
}

export interface DemoFile {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  duration_ms: number | null;
  bytes: Uint8Array | null;
  status: string;
  created_at: string;
  uploaded_at: string | null;
  expires_at: string;
  warnings: string[];
}

/** The parts of fixtures.json the backend reads as they are. */
export interface DemoConstants {
  quietHours: { time_zone: string; until_hour: number };
  quota: {
    warning_ratio: number;
    frees_in_s: Record<'new_contacts' | 'known_contacts' | 'messages' | 'hourly' | 'minute', number>;
    priority: { used: number; limit: number; remaining: number };
    cold_contacts: { used: number; limit: number; remaining: number };
    warming: { stage: string; active_days: number; active_days_until_warm: number | null };
  };
  activityCurve: { hour: number; weight: number }[];
  participantsJoinedAt: Rel;
  fleet: { median: number | null; lowest_tenth: number | null; back_per_100: number | null; rated: number | null; one_way: number | null };
  apiStatus: { status: string; version: string | null };
  webhooks: (Record<string, unknown> & { id: string; last_success_at: Rel; last_failure_at: Rel; deliveries: (Record<string, unknown> & { created_at: Rel })[] })[];
  replies: string[];
  boot: { unread_chats: string[]; device_message: { chat: string; body: string; created_at: Rel }; released_chat: string };
}

export interface DemoSeed {
  lines: DemoLine[];
  chats: DemoChat[];
  messages: DemoMessage[];
  contacts: DemoContact[];
  files: DemoFile[];
  attention: AttentionEntry[];
  /** Handy references for the simulator and tests. */
  ref: { lines: Record<'iphone' | 'android' | 'byodMac' | 'byodNoSms' | 'inbound' | 'shared', string>; releasedContact: string; chats: Record<string, string> };
  constants: DemoConstants;
}

const KIT_DEMO = path.join(process.cwd(), 'kit/demo');

/** The next whole hour `hour`:00 in a time zone, as an ISO time. */
export function nextLocalHour(hour: number, timeZone: string, from = Date.now()): string {
  const start = Math.ceil(from / 3600_000) * 3600_000;
  for (let t = start; t < start + 48 * 3600_000; t += 3600_000) {
    const h = Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(t));
    if (h === hour) return new Date(t).toISOString();
  }
  return new Date(start + 8 * 3600_000).toISOString();
}

/** A relative fixture time, resolved against `base` (ms). */
export function resolveTime(t: Rel, base: number): string | null {
  if (!t) return null;
  if (t.next_local_hour !== undefined) return nextLocalHour(t.next_local_hour, t.time_zone ?? 'UTC', base);
  const ms = t.ago !== undefined ? -t.ago * 60_000 : t.in !== undefined ? t.in * 60_000 : -(t.ago_s ?? 0) * 1000;
  return new Date(base + ms).toISOString();
}

type Fixtures = Record<string, unknown> & {
  lines: (Record<string, unknown> & { ref: string; health: Record<string, unknown>; config: DemoLine['extra']['config']; report: DemoLine['extra']['report']; score_history: { score: number; band: string }[]; new_chat_outbound_number?: string })[];
  contacts: DemoContact[];
  files: { ref: string; path: string; filename: string; content_type: string; duration_ms: number | null; created_at: Rel; expires_at: Rel }[];
  chats: (Record<string, unknown> & { ref: string; line: string; contact_handle: string; outbound_number: string | null; health: (Record<string, unknown> & { last_inbound_at: Rel; last_outbound_at: Rel }) | null; messages: (Record<string, unknown> & { ref: string; direction: 'inbound' | 'outbound'; created_at: Rel })[] })[];
  attention: (Omit<AttentionEntry, 'line_id' | 'since'> & { line: string; since: Rel })[];
};

let cached: Fixtures | null = null;
const fixtures = (): Fixtures => (cached ??= JSON.parse(readFileSync(path.join(KIT_DEMO, 'fixtures.json'), 'utf8')) as Fixtures);

export function buildSeed(ids: IdMaker, now: number): DemoSeed {
  const f = fixtures();
  const at = (t: Rel) => resolveTime(t, now);
  const lineIds: Record<string, string> = {};
  const lines: DemoLine[] = f.lines.map((l) => {
    const { ref, health, config, report, score_history, new_chat_outbound_number, ...rest } = l;
    const id = (lineIds[ref] = ids.id('line'));
    const remote = rest as unknown as RemoteLine & { limits: DemoLine['limits']; used: DemoLine['used']; timezone: string; created_at: Rel; cancel_at: Rel; pending_variant: { inbound_only: boolean; effective_at: Rel } | null };
    const byod = health.kind === 'byod' ? (health as Record<string, unknown>) : null;
    return {
      ...remote,
      id,
      created_at: at(remote.created_at)!,
      cancel_at: at(remote.cancel_at),
      pending_variant: remote.pending_variant ? { inbound_only: remote.pending_variant.inbound_only, effective_at: at(remote.pending_variant.effective_at)! } : null,
      health: byod
        ? { kind: 'byod', state: String(byod.state), device_state: String(byod.device_state), caps: byod.runtime_capabilities as Record<string, CapabilityState>, apple_id_flagged: Boolean(byod.apple_id_flagged) }
        : (health as DemoLine['health']),
      extra: {
        byod: byod
          ? {
              last_heartbeat_at: byod.last_heartbeat_at as Rel,
              last_offline_at: byod.last_offline_at as Rel,
              bridge_version: String(byod.bridge_version),
              storage_free_bytes: Number(byod.storage_free_bytes),
              last_error: (byod.last_error as string | null) ?? null,
              warnings: (byod.warnings as string[]) ?? [],
            }
          : null,
        config,
        report,
        scoreHistory: score_history,
        newChatOutboundNumber: new_chat_outbound_number ?? null,
      },
    } as DemoLine;
  });

  const files: DemoFile[] = [];
  const fileIds: Record<string, DemoFile> = {};
  const file = (ref: string): DemoFile => {
    if (fileIds[ref]) return fileIds[ref];
    const spec = f.files.find((x) => x.ref === ref)!;
    const bytes = new Uint8Array(readFileSync(path.join(KIT_DEMO, spec.path)));
    const created = at(spec.created_at)!;
    const out: DemoFile = { filename: spec.filename, content_type: spec.content_type, duration_ms: spec.duration_ms, bytes, created_at: created, expires_at: at(spec.expires_at)!, id: ids.id('att'), size_bytes: bytes.length, status: 'ready', uploaded_at: created, warnings: [] };
    files.push(out);
    return (fileIds[ref] = out);
  };

  const chats: DemoChat[] = [];
  const messages: DemoMessage[] = [];
  const chatIds: Record<string, string> = {};
  const messageIds: Record<string, string> = {};
  for (const c of f.chats) {
    const { ref, line, messages: list, health, ...rest } = c;
    const lineId = lineIds[line]!;
    const chat: DemoChat = {
      ...(rest as unknown as Omit<DemoChat, 'id' | 'line_id' | 'last_message_at' | 'health'>),
      id: (chatIds[ref] = ids.id('chat')),
      line_id: lineId,
      last_message_at: at({ ago: 0 })!,
      health: health ? ({ ...health, last_inbound_at: at(health.last_inbound_at), last_outbound_at: at(health.last_outbound_at) } as DemoChat['health']) : null,
    };
    chats.push(chat);
    const own = chat.outbound_number ?? lines.find((l) => l.id === lineId)!.phone_number;
    for (const m of list) {
      const { ref: mref, created_at, reply_to, attachments, reactions, scheduled_for, failed_at, ...fields } = m as typeof m & { reply_to?: string; attachments?: string[]; reactions?: (Record<string, unknown> & { created_at: Rel })[]; scheduled_for?: Rel; failed_at?: Rel };
      const inbound = m.direction === 'inbound';
      const created = at(created_at)!;
      const status = (fields.status as string | undefined) ?? (inbound ? 'delivered' : 'read');
      const sentLike = ['sent', 'delivered', 'read'].includes(status);
      const refs = (attachments ?? []).map(file);
      const msg: DemoMessage = {
        id: (messageIds[mref] = ids.id('msg')),
        line_id: lineId, chat_id: chat.id, origin: 'api', direction: m.direction, kind: 'message',
        to: inbound ? own : chat.contact_handle, from: inbound ? chat.contact_handle : own,
        body: null, channel: 'auto', service: 'iMessage', status, effect: null, reply_to_message_id: reply_to ? messageIds[reply_to]! : null,
        use_typing_indicator: false, metadata: null, system: false,
        attachments: refs.map((x) => ({ id: x.id, content_type: x.content_type, filename: x.filename, size_bytes: x.size_bytes, duration_ms: null })),
        reactions: (reactions ?? []).map((r) => ({ ...(r as unknown as RemoteMessage['reactions'][number]), created_at: at(r.created_at)! })),
        scheduled_for: at(scheduled_for ?? null), schedule_reason: null, reply_lane: false, priority: false, ignore_quiet_hours: false, cancel_on_reply: false, queue_info: null,
        created_at: created,
        queued_at: inbound ? null : created,
        sent_at: !inbound && sentLike ? created : null,
        delivered_at: inbound || status === 'delivered' || status === 'read' ? created : null,
        read_at: !inbound && status === 'read' ? at({ ago: (created_at!.ago ?? 0) - 1 }) : null,
        failed_at: at(failed_at ?? null), cancelled_at: null, error_code: null, error_message: null,
        ...(fields as Partial<DemoMessage>),
      };
      messages.push(msg);
    }
    chat.last_message_at = messages.filter((x) => x.chat_id === chat.id).map((x) => x.created_at).sort().at(-1) ?? chat.last_message_at;
  }

  const attention: AttentionEntry[] = f.attention.map(({ line, since, ...a }) => ({ line_id: lineIds[line]!, phone_number: a.phone_number, ownership: a.ownership, since: at(since), reasons: a.reasons, detail_withheld: a.detail_withheld }));
  const constants: DemoConstants = {
    quietHours: f.quiet_hours as DemoConstants['quietHours'],
    quota: f.quota as DemoConstants['quota'],
    activityCurve: f.activity_curve as DemoConstants['activityCurve'],
    participantsJoinedAt: f.participants_joined_at as Rel,
    fleet: f.fleet as DemoConstants['fleet'],
    apiStatus: f.api_status as DemoConstants['apiStatus'],
    webhooks: f.webhooks as DemoConstants['webhooks'],
    replies: f.replies as string[],
    boot: f.boot as DemoConstants['boot'],
  };
  const released = f.chats.find((c) => c.ref === constants.boot.released_chat)!;
  return {
    lines,
    chats,
    messages,
    contacts: f.contacts.map((c) => ({ ...c })),
    files,
    attention,
    ref: { lines: lineIds as DemoSeed['ref']['lines'], releasedContact: released.contact_handle, chats: chatIds },
    constants,
  };
}
