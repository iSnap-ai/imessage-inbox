/**
 * kit/vectors/isnap-client.json: the reference iSnap backend (the official
 * SDK behind lib/backend/isnap) against a scripted fake transport. Each case
 * gives the responses in order, and expects the requests the client sent,
 * the waits between attempts (as bounds: the back-off has jitter) and the
 * outcome.
 */
import { IsnapBackend } from '@/lib/backend/isnap/backend';
import { isBackendError } from '@/lib/backend/errors';
import { wellFormed } from './text';

export const KEY = 'isnap_test_' + '0'.repeat(64);
const BASE_URL = 'http://127.0.0.1:4010';
const TRACE = '0123456789abcdef0123456789abcdef';

/** `path` is given only in the cases marked `any_order`, where each request is answered by its path. */
type Reply = { path?: string; status: number; body?: unknown; text?: string; headers?: Record<string, string> } | { network_error: true };
interface Recorded {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  at: number;
}

export interface ClientCase {
  name: string;
  /** The reference method called; `args` are its arguments. */
  call: { method: string; args: unknown[] };
  /** Which client the reference uses: interactive (a person waits) or background (jobs). */
  client: 'interactive' | 'background';
  /** The call sends several requests at once (apiStatus): they may go in any order. */
  any_order?: true;
  replies: Reply[];
  expect: {
    requests: { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; body: unknown }[];
    /** The same Idempotency-Key on every attempt: its value, "any" for one the client makes, or null for none. */
    idempotency_key: string | null;
    delays: { min_ms: number; max_ms: number }[];
    outcome: { result: unknown } | { error: { status: number; code: string; kind: string; retry_after: number | null; issues: { path: string; code: string }[]; trace_id: string | null; request_id: string | null } };
  };
}

const okBody = (data: unknown) => ({ success: true, data, error: null, trace_id: TRACE, request_id: 'req_KitVector0001' });
const ok = (data: unknown, status = 200): Reply => ({ status, body: okBody(data) });
/** A 200 without trace_id and request_id, so a failure to read it has none, whichever the client keeps. */
const okNoIds = (data: unknown): Reply => ({ status: 200, body: { success: true, data, error: null } });
const fail = (status: number, code: string | undefined, extra: Record<string, unknown> = {}): Reply => ({
  status,
  body: { success: false, data: null, error: { status, ...(code ? { code } : {}), message: 'Ignored by the client.', ...extra }, trace_id: TRACE, request_id: 'req_KitVector0001' },
});

const message = {
  id: 'msg_KitClient0000000000000001', line_id: 'line_KitClient000000000000001', direction: 'outbound', kind: 'message', to: '+12025550110', from: '+12025550100',
  body: 'Hello from the kit', channel: 'auto', service: null, status: 'queued', effect: null, reply_to_message_id: null, use_typing_indicator: false,
  metadata: { inbox_send_id: 'kit-send-key-0001' }, system: false, attachments: [], reactions: [], scheduled_for: null, schedule_reason: null, reply_lane: false,
  priority: false, ignore_quiet_hours: false, cancel_on_reply: false, contact_origin: null, queue_info: { queue_position: 0, is_new_contact: false },
  created_at: '2026-12-01T10:00:00.000Z', queued_at: '2026-12-01T10:00:00.000Z', sent_at: null, delivered_at: null, read_at: null, failed_at: null,
  cancelled_at: null, error_code: null, error_message: null,
};
const sendArgs = [{ line_id: 'line_KitClient000000000000001', to: '+12025550110', body: 'Hello from the kit' }, 'kit-send-key-0001', { inbox_send_id: 'kit-send-key-0001' }];
const backoff = (attempt: number) => ({ min_ms: 250 * 2 ** attempt, max_ms: 250 * 2 ** attempt + 100 });

// Answers with content, as iSnap sends them: every field of the public OpenAPI
// schema, typed as it says (arrays as arrays), and each nullable field set in
// one object and null in another. A client that reads a list from the wrong
// key, or whose models are stricter than those types, fails.

/**
 * Metadata another program keeps on a line. Its keys end in _at and its dates
 * are not in the form of P-62: nothing in it is rewritten, read or sent.
 */
const othersMetadata = { crm_synced_at: '2026-03-04T09:30:00+01:00', renewed_at: '2026-03-04', visit: { booked_at: '2026-03-04T09:30:00Z' } };
/** Lines as GET /v1/lines/my sends them; `capabilities` is an array of service names, or null. */
const rentalLine = {
  id: 'line_KitClient000000000000001', phone_number: '+12025550100', area_code: '202', country_code: 'US', state: 'DC', state_name: 'District of Columbia',
  billing_tier: 'rental_iphone', byod: false, inbound_only: false, capabilities: ['imessage', 'sms'], status: 'active', monthly_price: 0, stripe_subscription_id: null,
  activated_at: '2026-11-01T10:00:00.000Z', expires_at: null, anniversary_at: '2026-11-01T10:00:00.000Z', cancel_at: null, billing_anchor_at: null, next_anchor_at: null,
  pending_variant: null, created_at: '2026-11-01T09:58:00.000Z', metadata: { inbox_label: 'Front desk', ...othersMetadata }, end_user_ref: null, test_line: false, shared: false,
  fulfillment_status: null, health_score: null,
};
const byodLine = {
  id: 'line_KitClient000000000000002', phone_number: '', area_code: null, country_code: null, state: null, state_name: null,
  billing_tier: 'byod_imessage', byod: true, inbound_only: true, capabilities: ['imessage', 'sms'], status: 'active', monthly_price: 0, stripe_subscription_id: 'sub_KitClient0000000000000001',
  activated_at: '2026-11-02T10:00:00.000Z', expires_at: null, anniversary_at: '2026-11-02T10:00:00.000Z', cancel_at: '2027-01-02T10:00:00.000Z',
  billing_anchor_at: '2026-11-02T10:00:00.000Z', next_anchor_at: '2027-01-02T10:00:00.000Z',
  pending_variant: { inbound_only: false, effective_at: '2027-01-02T10:00:00.000Z' }, created_at: '2026-11-02T09:58:00.000Z', metadata: null,
  end_user_ref: 'kit-user-0001', test_line: false, shared: false, fulfillment_status: null,
  health_score: { score: 34, band: 'medium', version: 1, computed_at: '2026-12-01T09:05:00.000Z', top_factors: [{ id: 'reply_rate_drop', label: 'Fewer replies', contribution: 22.5 }] },
  protection: { state: 'slowed', since: '2026-12-01T08:00:00.000Z', reason: 'reply_rate_drop', detail: { replied: 1, of: 12 }, still_sending: 'all' },
};
const reservedLine = {
  ...rentalLine, id: 'line_KitClient000000000000003', phone_number: '+12025550102', capabilities: null, status: 'reserved', activated_at: null,
  expires_at: '2026-12-01T10:15:00.000Z', anniversary_at: null, created_at: '2026-12-01T09:00:00.000Z', metadata: {}, fulfillment_status: 'open',
  health_score: { score: null, band: 'unknown', version: 1, computed_at: '2026-12-01T09:05:00.000Z', top_factors: [] },
  protection: { state: 'normal', since: null, reason: null, detail: null, still_sending: 'all' },
};
/** A line as PATCH /v1/lines/{id} answers it: no health_score, and no protection. */
const { health_score: _noScore, ...patchedLine } = { ...rentalLine, metadata: othersMetadata };
/** Not in the public schema: iSnap can add a field to any object, and no view passes one on (P-6). */
const added_later = 'not in the contract';
const attentionEntries = [
  { line_id: 'line_KitClient000000000000002', phone_number: null, ownership: 'byod', since: '2026-12-01T09:30:00.000Z', reasons: ['line_bridge_not_reporting', 'storage_below_floor'], detail_withheld: false, added_later },
  { line_id: 'line_KitClient000000000000001', phone_number: '+12025550100', ownership: 'rental', since: null, reasons: [], detail_withheld: true },
];
/** A BYOD line's health as GET /v1/lines/{id}/health sends it: device_state is a string. */
const byodHealth = {
  line_id: 'line_KitClient000000000000002', byod: true, state: 'degraded', last_heartbeat_at: '2026-12-01T09:59:30.000Z', daily_quota_remaining: 40, apple_id_flagged: false,
  last_error: 'not_receiving', last_offline_at: '2026-11-30T22:00:00.000Z', bridge_version: '3.2.1',
  runtime_capabilities: { imessage: 'active', sms_fallback: 'degraded', send_text: 'active', reactions_out: 'disabled' }, device_state: 'degraded',
  storage_free_bytes: 52428800, warnings: ['messages_spam_filter_on'],
};
/** null is "not reported" (runtime_capabilities) and "not measured" (warnings), not {} and []. */
const byodHealthNoSession = {
  ...byodHealth, state: 'offline', last_heartbeat_at: null, last_error: null, last_offline_at: null, bridge_version: null, runtime_capabilities: null,
  device_state: null, storage_free_bytes: null, warnings: null,
};
/** Messages as GET /v1/messages and GET /v1/messages/{id} send them. */
const queueInfo = {
  queue_position: 2, is_new_contact: true, daily_new_contacts_used: 20, daily_new_contact_limit: 20, daily_known_contacts_used: 4, daily_known_contact_limit: 200,
  daily_messages_used: 30, daily_total_message_limit: 500, reply_lane: false, daily_replies_used: 0, daily_reply_limit: 500,
};
const fullMessage = {
  id: 'msg_KitClient0000000000000011', line_id: 'line_KitClient000000000000001', direction: 'outbound', kind: 'message', to: '+12025550110', from: '+12025550100',
  body: 'See you at 7', channel: 'auto', service: 'iMessage', status: 'read', effect: { type: 'bubble', name: 'gentle' }, sender_in_contacts: null,
  reply_to_message_id: 'msg_KitClient0000000000000010', use_typing_indicator: true, metadata: { inbox_send_id: 'kit-send-key-0011' }, system: false,
  attachments: [{ id: 'att_KitClient0000000000000001', content_type: 'image/png', filename: 'floor-plan.png', size_bytes: 48213, duration_ms: null }],
  content_retained: true,
  reactions: [{ reaction_type: 'like', reaction_emoji: null, from_handle: '+12025550110', direction: 'inbound', created_at: '2026-12-01T10:05:00.000Z' }],
  scheduled_for: null, schedule_reason: null, reason_detail: null, reply_lane: true, priority: true, ignore_quiet_hours: true, cancel_on_reply: false,
  contact_origin: 'inbound', engagement: 'direct_reply', queue_info: { ...queueInfo, queue_position: 0, is_new_contact: false, reply_lane: true, daily_replies_used: 5 },
  created_at: '2026-12-01T10:00:00.000Z', queued_at: '2026-12-01T10:00:00.000Z', sent_at: '2026-12-01T10:00:02.000Z', delivered_at: '2026-12-01T10:00:03.000Z',
  read_at: '2026-12-01T10:04:00.000Z', failed_at: null, error_code: null, error_message: null, cancelled_at: null,
};
const heldMessage = {
  ...fullMessage, id: 'msg_KitClient0000000000000012', to: '+12025550112', body: 'Welcome to the club', service: null, status: 'scheduled',
  effect: { type: 'screen', name: 'confetti' }, reply_to_message_id: null, use_typing_indicator: false, metadata: null, attachments: [], reactions: [],
  scheduled_for: '2026-12-01T13:00:00.000Z', schedule_reason: 'new_contact_quota_exceeded', reason_detail: { used: 20, limit: 20, resets_at: '2026-12-01T13:00:00.000Z' },
  reply_lane: false, priority: false, ignore_quiet_hours: false, cancel_on_reply: true, contact_origin: 'cold', engagement: 'unengaged', queue_info: queueInfo,
  created_at: '2026-12-01T09:00:00.000Z', queued_at: '2026-12-01T09:00:00.000Z', sent_at: null, delivered_at: null, read_at: null,
};
/** Waits for its contact to write: no departure time, and a next_at that is null. */
const waitingMessage = {
  ...heldMessage, id: 'msg_KitClient0000000000000016', to: '+12025550115', body: 'Still interested?', effect: null, scheduled_for: null, schedule_reason: 'followup_backoff',
  reason_detail: { next_at: null }, attachments: [{ ...fullMessage.attachments[0] }], reactions: [{ ...fullMessage.reactions[0], from_handle: '+12025550115' }],
};
const inboundVoice = {
  ...fullMessage, id: 'msg_KitClient0000000000000013', direction: 'inbound', kind: 'voice', to: '+12025550100', from: '+12025550111',
  body: null, effect: null, status: 'delivered', sender_in_contacts: true, reply_to_message_id: null, use_typing_indicator: false, metadata: null,
  attachments: [{ id: 'att_KitClient0000000000000002', content_type: 'audio/x-caf', filename: 'Audio Message.caf', size_bytes: 20480, duration_ms: 5200 }],
  reactions: [{ reaction_type: 'custom', reaction_emoji: '\u{1F389}', from_handle: '+12025550100', direction: 'outbound', created_at: '2026-12-01T09:31:00.000Z' }],
  reply_lane: false, priority: false, ignore_quiet_hours: false, contact_origin: null, engagement: null, queue_info: null,
  created_at: '2026-12-01T09:30:00.000Z', queued_at: null, sent_at: null, delivered_at: '2026-12-01T09:30:00.000Z', read_at: null,
};
const failedMessage = {
  ...heldMessage, id: 'msg_KitClient0000000000000014', to: '+12025550113', body: 'Your order shipped', service: 'SMS', channel: 'SMS', status: 'failed', effect: null,
  scheduled_for: null, schedule_reason: null, reason_detail: null, content_retained: false, contact_origin: 'opted_in', engagement: 'engaged',
  queue_info: { ...queueInfo, queue_position: 0, is_new_contact: false }, sent_at: '2026-12-01T09:00:05.000Z', failed_at: '2026-12-01T09:01:00.000Z',
  error_code: 'carrier_unavailable', error_message: 'Not delivered.',
};
const cancelledMessage = { ...heldMessage, id: 'msg_KitClient0000000000000015', to: '+12025550114', status: 'cancelled', cancelled_at: '2026-12-01T09:10:00.000Z' };
/** Chats as GET /v1/chats and GET /v1/chats/{chat_id} send them. */
const chatHealth = { status: 'at_risk', reason: 'no_reply_streak', rule: 'chat-health/1', unanswered_outbound: 2, last_inbound_at: '2026-11-20T10:00:00.000Z', last_outbound_at: '2026-12-01T10:00:00.000Z' };
const chat = {
  id: 'chat_KitClient000000000000001', line_id: 'line_KitClient000000000000001', contact_handle: '+12025550110', is_group: false, member_count: null, outbound_number: null,
  last_message_at: '2026-12-01T10:00:00.000Z', message_count: 14, unread_count: 6, health: chatHealth, created_at: '2026-11-20T09:00:00.000Z', updated_at: '2026-12-01T10:05:00.000Z',
};
const groupChat = {
  ...chat, id: 'chat_KitClient000000000000002', contact_handle: 'chat123456789012345678', is_group: true, member_count: 3, message_count: 40, unread_count: 12, health: null,
};
const sharedChat = {
  ...chat, id: 'chat_KitClient000000000000003', line_id: 'line_KitClient000000000000004', contact_handle: '+12025550115', outbound_number: '+12025550103', message_count: 1,
  unread_count: 1, health: { ...chatHealth, status: 'healthy', reason: null, unanswered_outbound: 0, last_outbound_at: null },
};
const newChat = {
  ...chat, id: 'chat_KitClient000000000000004', contact_handle: '+12025550116', message_count: 1, unread_count: 0,
  health: { ...chatHealth, status: 'healthy', reason: null, unanswered_outbound: 1, last_inbound_at: null },
};
const webhooks = [
  {
    id: 'wh_KitClient00000000000000001', url: 'https://inbox.example.com/api/webhooks/isnap', events: ['*'], line_ids: null, active: true, failure_count: 0,
    last_success_at: '2026-12-01T09:59:00.000Z', last_failure_at: null, created_at: '2026-11-01T10:00:00.000Z',
  },
  {
    id: 'wh_KitClient00000000000000002', url: 'https://hooks.example.com/isnap', events: ['message.*', 'line.*'], line_ids: ['line_KitClient000000000000001'], active: false,
    failure_count: 3, last_success_at: null, last_failure_at: '2026-12-01T08:00:00.000Z', created_at: '2026-11-15T10:00:00.000Z',
  },
];
/** The public schema types events nullable and optional, and says it is never null. */
const webhooksNoEvents = [
  { ...webhooks[0], id: 'wh_KitClient00000000000000003', events: null },
  { ...webhooks[0], id: 'wh_KitClient00000000000000004', events: undefined },
];
/** GET /v1/health answers a bare body, without the envelope, on 200 and on 503. */
const health = (status: 'ok' | 'degraded'): Reply => ({
  path: '/v1/health',
  status: status === 'ok' ? 200 : 503,
  body: { status, timestamp: '2026-12-01T10:00:00.000Z', checks: { database: 'ok', queue: status === 'ok' ? 'ok' : 'error' } },
});
const version: Reply = { path: '/v1/version', ...(ok({ version: '2.143.19' }) as { status: number; body: unknown }) };
const queue = {
  line_id: 'line_KitClient000000000000001',
  summary: {
    total_queued: 1, total_scheduled: 1, total_delivered_to_device: 0, next_scheduled_at: '2026-12-01T13:00:00.000Z',
    waiting_by_reason: [{ reason: 'new_contact_quota_exceeded', count: 1, next_at: '2026-12-01T13:00:00.000Z' }], last_scheduled_at: '2026-12-01T13:00:00.000Z',
    timezone: 'America/New_York', daily_new_contacts_used: 20, daily_new_contact_limit: 20, daily_known_contacts_used: 4, daily_known_contact_limit: 200,
    daily_messages_used: 30, daily_total_message_limit: 500, hourly_messages_used: 6, hourly_message_limit: 100, minute_messages_used: 0, minute_message_limit: 10,
    daily_replies_used: 0, daily_reply_limit: 500,
    buckets_warning: { new_contacts_at_80_percent: true, known_contacts_at_80_percent: false, messages_at_80_percent: false, hourly_at_80_percent: false, minute_at_80_percent: false },
  },
  items: [
    {
      id: 'msg_KitClient0000000000000002', to: '+12025550111', body: 'Your table is ready', status: 'queued', scheduled_for: '2026-12-01T10:00:00.000Z', schedule_reason: null,
      queue_position: 1, is_new_contact: false, target_activity_hour: null, timezone: 'America/New_York', created_at: '2026-12-01T10:00:00.000Z',
    },
    {
      id: 'msg_KitClient0000000000000003', to: '+12025550112', body: 'Welcome to the club', status: 'scheduled', scheduled_for: '2026-12-01T13:00:00.000Z',
      schedule_reason: 'new_contact_quota_exceeded', queue_position: 2, is_new_contact: true, target_activity_hour: 8, timezone: 'America/New_York', created_at: '2026-12-01T09:00:00.000Z',
    },
  ],
  has_more: false,
  next_cursor: null,
};
/** One good reason first and one last: the entries between them are not a reason and a count. */
const queueWithBadReasons = {
  ...queue,
  summary: {
    ...queue.summary,
    waiting_by_reason: [
      { reason: 'new_contact_quota_exceeded', count: 3, next_at: '2026-12-01T13:00:00.000Z' },
      { reason: 'hourly_limit_exceeded', next_at: null },
      { reason: 'minute_limit_exceeded', count: '2', next_at: null },
      { count: 4, next_at: null },
      null,
      'quiet_hours',
      { reason: 'total_message_quota_exceeded', count: 1, next_at: null },
    ],
  },
  items: [],
  has_more: true,
  next_cursor: 'c2',
};
/** Nothing is held: the summary has no times, and an item has every nullable field null. A cursor without has_more counts for nothing. */
const queueNulls = {
  ...queue,
  summary: { ...queue.summary, total_scheduled: 0, next_scheduled_at: null, last_scheduled_at: null, waiting_by_reason: [] },
  items: [{ ...queue.items[0], body: null, is_new_contact: null }],
  next_cursor: 'c3',
};
/** The numbers differ, so a field read from another one fails. Counters over their limit have a time, the others null. */
const quota = {
  line_id: 'line_KitClient000000000000001',
  daily_new_contacts_used: 23, daily_new_contact_limit: 21, daily_known_contacts_used: 41, daily_known_contact_limit: 200, daily_messages_used: 90, daily_total_message_limit: 500,
  hourly_messages_used: 61, hourly_message_limit: 60, minute_messages_used: 3, minute_message_limit: 10, daily_replies_used: 310, daily_reply_limit: 300,
  minute_frees_at: null, hourly_frees_at: '2026-12-01T10:20:00.000Z', daily_total_frees_at: null, daily_new_frees_at: '2026-12-01T18:00:00.000Z', daily_known_frees_at: null,
  daily_reply_frees_at: '2026-12-02T09:00:00.000Z',
  priority: { limit: 50, used: 12, remaining: 38 }, cold_contacts: { limit: 15, used: 4, remaining: 11 },
  buckets_warning: { new_contacts_at_80_percent: true, known_contacts_at_80_percent: false, messages_at_80_percent: false, hourly_at_80_percent: true, minute_at_80_percent: false },
  warming: { stage: 'ramping_2', active_days: 6, active_days_until_warm: 8, held: true, band: 'medium' }, effective_caps: { daily_new: 21, daily_total: 500, hourly: 60, minute: 10 },
};
/** No counter at its limit, and a line whose warming is done. */
const quotaNulls = {
  ...quota, hourly_messages_used: 5, daily_new_contacts_used: 2, daily_replies_used: 10, hourly_frees_at: null, daily_new_frees_at: null, daily_reply_frees_at: null,
  buckets_warning: { new_contacts_at_80_percent: false, known_contacts_at_80_percent: false, messages_at_80_percent: false, hourly_at_80_percent: false, minute_at_80_percent: false },
  warming: { stage: 'warm', active_days: 21, active_days_until_warm: null, held: false, band: null },
};
const knob = (current: number, max: number) => ({ current, default: max, min: 0, max });
const config = {
  line_id: 'line_KitClient000000000000001',
  config: {
    default_use_typing_indicator: true, quota_overflow_behavior: 'queue', daily_new_contact_limit: 21, daily_known_contact_limit: 200, daily_total_message_limit: 500,
    hourly_message_limit: 60, minute_message_limit: 10, min_inter_message_seconds: 2, min_inter_new_contact_seconds: 90, max_queue_depth: 1000, reply_window_hours: 24,
    reply_max_per_inbound: 5, daily_reply_limit: 300, daily_priority_limit: 50, timezone: 'America/Chicago', activity_curve: [{ hour: 9, weight: 4, added_later }, { hour: 13, weight: 10 }, { hour: 20, weight: 1 }],
    message_retention: { mode: 'standard' },
  },
  overridden_keys: ['timezone', 'activity_curve'],
  knobs: {
    daily_new_contact_limit: knob(21, 30), daily_known_contact_limit: knob(200, 200), daily_total_message_limit: knob(500, 500), hourly_message_limit: knob(60, 60),
    minute_message_limit: knob(10, 10), reply_window_hours: knob(24, 72), reply_max_per_inbound: knob(5, 10), daily_reply_limit: knob(300, 500), daily_priority_limit: knob(50, 100),
  },
  default_activity_curve: [{ hour: 10, weight: 5 }, { hour: 18, weight: 5 }],
};
const scoreHistory = {
  line_id: 'line_KitClient000000000000001',
  items: [
    { score: 12, band: 'low', version: 1, computed_at: '2026-12-01T08:05:00.000Z', top_factors: [], hour: '2026-12-01T08:00:00.000Z' },
    { score: 34, band: 'medium', version: 1, computed_at: '2026-12-01T09:05:00.000Z', top_factors: [{ id: 'reply_rate_drop', label: 'Fewer replies', contribution: 22 }], hour: '2026-12-01T09:00:00.000Z' },
    { score: null, band: 'unknown', version: 1, computed_at: '2026-12-01T10:05:00.000Z', top_factors: [], hour: '2026-12-01T10:00:00.000Z' },
  ],
};
const report = {
  line_id: 'line_KitClient000000000000001', version: 1, computed_at: '2026-12-01T09:05:00.000Z', score: 34, band: 'medium', summary: 'Worth watching.',
  items: [{ factor_id: 'reply_rate_drop', explanation: 'Fewer contacts reply than last week.', action: 'Send fewer first messages for a few days.' }],
};
const reportNulls = { line_id: 'line_KitClient000000000000001', version: null, computed_at: null, score: null, band: 'unknown', summary: 'Not enough traffic to judge.', items: [] };
/** Deliveries as GET /v1/webhooks/{id}/deliveries sends them; request_body_snippet is never read. */
const delivery = {
  id: 'whd_KitClient000000000000001', webhook_id: 'wh_KitClient00000000000000001', event_id: 'evt_KitClient000000000000001', event_type: 'message.received', attempt_number: 7,
  status: 'failed', request_headers: { 'content-type': 'application/json', 'webhook-signature': '[redacted]' }, request_body_snippet: '{"event_type":"message.received"}',
  response_status: 500, response_body_snippet: 'Internal error', delivered_at: null, next_retry_at: null, replay_of: null, created_at: '2026-12-01T08:00:00.000Z',
};
const deliveries = [
  delivery,
  {
    ...delivery, id: 'whd_KitClient000000000000002', event_id: 'evt_KitClient000000000000002', attempt_number: 1, status: 'success', response_status: 204, response_body_snippet: null,
    delivered_at: '2026-12-01T08:30:01.000Z', replay_of: 'whd_KitClient000000000000001', created_at: '2026-12-01T08:30:00.000Z',
  },
  {
    ...delivery, id: 'whd_KitClient000000000000003', event_id: 'evt_KitClient000000000000003', event_type: 'line.status_changed', attempt_number: 0, status: 'pending',
    request_headers: null, request_body_snippet: null, response_status: null, response_body_snippet: null, next_retry_at: '2026-12-01T10:01:00.000Z', created_at: '2026-12-01T10:00:00.000Z',
  },
  { ...delivery, id: 'whd_KitClient000000000000004', event_id: null, event_type: null, created_at: '2026-12-01T10:00:30.000Z' }, // typed nullable, though described as never null
];

const CASES: Omit<ClientCase, 'expect'>[] = [
  { name: 'send: 500, 500, then 202', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [fail(500, 'internal_error'), fail(500, 'internal_error'), ok(message, 202)] },
  { name: 'send: three 500s fail after two retries', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [fail(500, 'internal_error'), fail(500, 'internal_error'), fail(500, 'internal_error')] },
  { name: 'send: a 503 is retried', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [fail(503, 'service_unavailable'), ok(message, 202)] },
  { name: 'send: a 502 with a JSON envelope is not retried', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [fail(502, 'bad_gateway')] },
  { name: 'send: a 502 that is not JSON is retried', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [{ status: 502, text: '<html>Bad gateway</html>', headers: { 'content-type': 'text/html' } }, ok(message, 202)] },
  { name: 'send: connection errors are retried, then fail as connection_error', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [{ network_error: true }, { network_error: true }, { network_error: true }] },
  { name: 'send: a short 429 waits its retry_after, then retries', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [fail(429, 'rate_limit_exceeded', { retry_after: 1 }), ok(message, 202)] },
  { name: 'send: a 429 without retry_after backs off', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [fail(429, 'minute_limit_exceeded'), ok(message, 202)] },
  { name: 'send: a long 429 (over 5 s) fails at once with retry_after', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [fail(429, 'minute_limit_exceeded', { retry_after: 60 })] },
  { name: 'send: a quota error is never retried', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [fail(429, 'new_contact_quota_exceeded', { retry_after: 1 })] },
  { name: 'send: a 403 is not retried', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [fail(403, 'outbound_first_forbidden')] },
  { name: 'send: issue paths are joined with dots', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [fail(400, 'validation_failed', { issues: [{ path: ['attachments', 0], code: 'not_found' }, { path: ['effect', 'name'], code: 'invalid_enum_value' }, { path: 'body', code: 'too_big' }] })] },
  { name: 'send: an error without a code gets http_<status>', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [fail(418, undefined)] },
  { name: 'send: a failure without an error envelope', call: { method: 'send', args: sendArgs }, client: 'interactive', replies: [{ status: 409, body: { success: false, data: null, trace_id: TRACE, request_id: 'req_KitVector0001' } }] },
  { name: 'shareContactCard: never retried', call: { method: 'shareContactCard', args: ['chat_KitClient000000000000001', { first_name: 'Avery', phone_numbers: ['+12025550110'] }, 'kit-card-key-0001'] }, client: 'interactive', replies: [fail(500, 'internal_error')] },
  { name: 'webhooks.replay: never retried', call: { method: 'webhooks.replay', args: ['wh_KitClient00000000000000001', 'dlv_KitClient0000000000000001'] }, client: 'interactive', replies: [fail(503, 'service_unavailable')] },
  { name: 'markRead: the client makes a key and keeps it on the retry', call: { method: 'markRead', args: ['chat_KitClient000000000000001'] }, client: 'interactive', replies: [fail(500, 'internal_error'), ok({ chat_id: 'chat_KitClient000000000000001', read_at: '2026-12-01T10:00:00.000Z', marked_count: 2 })] },
  { name: 'lookup: a 202 is read as pending', call: { method: 'lookup', args: ['+12025550150'] }, client: 'interactive', replies: [ok({ handle: '+12025550150', imessage: null, pending: true, retry_after: 2 }, 202)] },
  { name: 'lookup: a final answer', call: { method: 'lookup', args: ['+12025550150', 'line_KitClient000000000000001'] }, client: 'interactive', replies: [ok({ handle: '+12025550150', imessage: true })] },
  { name: 'lineHealth: rental_health_not_exposed is a shape, not an error', call: { method: 'lineHealth', args: ['line_KitClient000000000000001'] }, client: 'interactive', replies: [fail(403, 'rental_health_not_exposed')] },
  { name: 'lineHealth: a non-BYOD line in the newer shape', call: { method: 'lineHealth', args: ['line_KitClient000000000000001'] }, client: 'interactive', replies: [ok({ line_id: 'line_KitClient000000000000001', byod: false, state: 'active' })] },
  { name: 'listMessages: a page with more', call: { method: 'listMessages', args: [{ line_id: 'line_KitClient000000000000001', contact: '+12025550110', order: 'desc', limit: 50, cursor: 'c1' }] }, client: 'background', replies: [ok({ items: [message], has_more: true, next_cursor: 'c2' })] },
  { name: 'listMessages: the last page has no next cursor even when one is sent', call: { method: 'listMessages', args: [{ line_id: 'line_KitClient000000000000001', since: '2026-12-01T09:50:00.000Z', limit: 100, cursor: 'c2' }] }, client: 'background', replies: [ok({ items: [], has_more: false, next_cursor: 'c3' })] },
  { name: 'listChats: the health filter is sent as given', call: { method: 'listChats', args: [{ health: 'at_risk,critical,opted_out', limit: 100 }] }, client: 'background', replies: [ok({ items: [], has_more: false, next_cursor: null })] },
  { name: 'getMessage: 404 is null', call: { method: 'getMessage', args: ['msg_KitClient0000000000000009'] }, client: 'interactive', replies: [fail(404, 'not_found')] },
  { name: 'getChat: a 500 on a background call is retried', call: { method: 'getChat', args: ['chat_KitClient000000000000001'] }, client: 'background', replies: [fail(500, 'internal_error'), ok({ id: 'chat_KitClient000000000000001', line_id: 'line_KitClient000000000000001', contact_handle: '+12025550110', is_group: false, member_count: null, outbound_number: null, last_message_at: '2026-12-01T10:00:00.000Z', health: null })] },
  // Answers with content (full objects): each list is read from its own key, and every field type is accepted.
  { name: 'checkKey: counts the lines of GET /v1/lines/my', call: { method: 'checkKey', args: [] }, client: 'interactive', replies: [ok({ lines: [rentalLine, byodLine, reservedLine] })] },
  { name: 'listLines: the lines of GET /v1/lines/my, capabilities as names', call: { method: 'listLines', args: [] }, client: 'background', replies: [ok({ lines: [rentalLine, byodLine, reservedLine] })] },
  { name: 'getLine: a line with every field set', call: { method: 'getLine', args: ['line_KitClient000000000000002'] }, client: 'interactive', replies: [ok(byodLine)] },
  { name: 'lineHealth: a BYOD line with every field set', call: { method: 'lineHealth', args: ['line_KitClient000000000000002'] }, client: 'interactive', replies: [ok(byodHealth)] },
  { name: 'lineHealth: a BYOD line with no device session, its nullable fields null', call: { method: 'lineHealth', args: ['line_KitClient000000000000002'] }, client: 'interactive', replies: [ok(byodHealthNoSession)] },
  { name: 'patchLineMetadata: the metadata goes out as given, null included, and comes back as sent', call: { method: 'patchLineMetadata', args: ['line_KitClient000000000000001', { inbox_label: null, ...othersMetadata }] }, client: 'interactive', replies: [ok(patchedLine)] },
  { name: 'attention: the entries of GET /v1/attention', call: { method: 'attention', args: [] }, client: 'background', replies: [ok({ entries: attentionEntries })] },
  { name: 'webhooks.list: the subscriptions of GET /v1/webhooks', call: { method: 'webhooks.list', args: [] }, client: 'interactive', replies: [ok({ webhooks })] },
  { name: 'webhooks.list: a subscription with events null or missing has an empty list', call: { method: 'webhooks.list', args: [] }, client: 'interactive', replies: [ok({ webhooks: webhooksNoEvents })] },
  { name: 'webhooks.deliveries: the items of a page', call: { method: 'webhooks.deliveries', args: ['wh_KitClient00000000000000001'] }, client: 'interactive', replies: [ok({ items: deliveries, has_more: false, next_cursor: null })] },
  { name: 'listChats: a page of chats with every field', call: { method: 'listChats', args: [{ health: 'at_risk,critical,opted_out', limit: 100 }] }, client: 'background', replies: [ok({ items: [chat, groupChat, sharedChat, newChat], has_more: true, next_cursor: 'c2' })] },
  { name: 'getChat: a chat with every field', call: { method: 'getChat', args: ['chat_KitClient000000000000003'] }, client: 'background', replies: [ok(sharedChat)] },
  { name: 'listMessages: a page of messages with every field', call: { method: 'listMessages', args: [{ line_id: 'line_KitClient000000000000001', since: '2026-12-01T09:00:00.000Z', limit: 100 }] }, client: 'background', replies: [ok({ items: [heldMessage, waitingMessage, inboundVoice, failedMessage, cancelledMessage], has_more: false, next_cursor: null })] },
  {
    name: 'listMessages: a text cut inside an emoji and a key named twice lose no message of the page',
    call: { method: 'listMessages', args: [{ line_id: 'line_KitClient000000000000001', limit: 100 }] },
    client: 'background',
    replies: [{ status: 200, headers: { 'content-type': 'application/json' }, text: JSON.stringify(okBody({ items: [{ ...inboundVoice, body: 'See you \ud83d' }, failedMessage, fullMessage], has_more: false, next_cursor: null })).replace('"body":"See you at 7"', '"body":"Another text","body":"See you at 7"') }],
  },
  { name: 'getMessage: a message with every field', call: { method: 'getMessage', args: ['msg_KitClient0000000000000011'] }, client: 'interactive', replies: [ok(fullMessage)] },
  { name: 'participants: the members of a group', call: { method: 'participants', args: ['chat_KitClient000000000000002'] }, client: 'interactive', replies: [ok({ items: [{ handle: '+12025550110', joined_at: '2026-11-20T10:00:00.000Z', added_later }, { handle: 'avery@example.com', joined_at: '2026-11-21T10:00:00.000Z' }] })] },
  { name: 'lineQuota: every counter, limit and time', call: { method: 'lineQuota', args: ['line_KitClient000000000000001'] }, client: 'interactive', replies: [ok(quota)] },
  { name: 'lineQuota: no counter at its limit, the nullable fields null', call: { method: 'lineQuota', args: ['line_KitClient000000000000001'] }, client: 'interactive', replies: [ok(quotaNulls)] },
  { name: 'lineConfig: the settings in force, under config', call: { method: 'lineConfig', args: ['line_KitClient000000000000001'] }, client: 'interactive', replies: [ok(config)] },
  { name: 'lineQueue: a page of the queue, waiting_by_reason as an object', call: { method: 'lineQueue', args: ['line_KitClient000000000000001', { limit: 50 }] }, client: 'interactive', replies: [ok(queue)] },
  { name: 'lineQueue: the nullable fields null, and no next cursor without has_more', call: { method: 'lineQueue', args: ['line_KitClient000000000000001', { limit: 50 }] }, client: 'interactive', replies: [ok(queueNulls)] },
  { name: 'lineQueue: a malformed waiting_by_reason entry is skipped, the others kept', call: { method: 'lineQueue', args: ['line_KitClient000000000000001', { limit: 50 }] }, client: 'interactive', replies: [ok(queueWithBadReasons)] },
  { name: 'lineScoreHistory: the hourly scores', call: { method: 'lineScoreHistory', args: ['line_KitClient000000000000001'] }, client: 'interactive', replies: [ok(scoreHistory)] },
  { name: 'lineReport: the score and its factors', call: { method: 'lineReport', args: ['line_KitClient000000000000001'] }, client: 'interactive', replies: [ok(report)] },
  { name: 'lineReport: a line with no score yet', call: { method: 'lineReport', args: ['line_KitClient000000000000001'] }, client: 'interactive', replies: [ok(reportNulls)] },
  // A required list that is missing or null: the answer is broken, not empty (an empty list would take every line off the account).
  { name: 'listLines: an answer without lines is invalid_response, never an empty list', call: { method: 'listLines', args: [] }, client: 'background', replies: [okNoIds({})] },
  { name: 'listMessages: items null is invalid_response, never an empty page', call: { method: 'listMessages', args: [{ line_id: 'line_KitClient000000000000001', limit: 100 }] }, client: 'background', replies: [okNoIds({ items: null, has_more: false, next_cursor: null })] },
  // GET /v1/health and GET /v1/version go out together: answered by path, in any order.
  { name: 'apiStatus: GET /v1/health is a bare body', call: { method: 'apiStatus', args: [] }, client: 'interactive', any_order: true, replies: [health('ok'), version] },
  { name: 'apiStatus: a bare 503 from GET /v1/health is degraded, not an error', call: { method: 'apiStatus', args: [] }, client: 'interactive', any_order: true, replies: [health('degraded'), version] },
];

function headersOf(init: RequestInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(init?.headers).forEach((v, k) => {
    if (['authorization', 'idempotency-key', 'content-type', 'accept'].includes(k)) out[k] = v;
  });
  return out;
}

/** Runs one case against the reference. Returns the expectation and the measured waits. */
export async function runClientCase(c: Omit<ClientCase, 'expect'>): Promise<{ expect: ClientCase['expect']; measured: number[] }> {
  const recorded: Recorded[] = [];
  const replies = [...c.replies];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    recorded.push({
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: headersOf(init),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      at: performance.now(),
    });
    const at = c.any_order ? replies.findIndex((x) => 'path' in x && x.path === url.pathname) : 0;
    const r = at >= 0 ? replies.splice(at, 1)[0] : undefined;
    if (!r) throw new Error('no reply left');
    if ('network_error' in r) throw new TypeError('fetch failed');
    return new Response(r.text ?? JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json', ...r.headers } });
  }) as typeof fetch;
  const backend = new IsnapBackend({ apiKey: KEY, baseUrl: BASE_URL, events: 'stream', feedPollSeconds: 300, lineIds: [] }, { fetch: fetchImpl });
  const [ns, fn] = c.call.method.includes('.') ? c.call.method.split('.') : [null, c.call.method];
  const target = (ns ? (backend as unknown as Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>>)[ns]! : (backend as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)) as Record<string, (...a: unknown[]) => Promise<unknown>>;
  let outcome: ClientCase['expect']['outcome'];
  try {
    const result = await target[fn!]!.apply(target, c.call.args);
    outcome = { result: result === undefined ? null : wellFormed(result) };
  } catch (err) {
    if (!isBackendError(err)) throw err;
    outcome = { error: { status: err.status, code: err.code, kind: err.kind, retry_after: err.retryAfter, issues: err.issues, trace_id: err.traceId, request_id: err.requestId } };
  }
  if (replies.length > 0) throw new Error(`${c.name}: ${replies.length} replies were not used`);
  const keys = new Set(recorded.map((r) => r.headers['idempotency-key'] ?? null));
  if (keys.size !== 1) throw new Error(`${c.name}: the key changed between attempts`);
  const key = [...keys][0]!;
  const given = c.call.args.find((a) => typeof a === 'string' && a.startsWith('kit-') && a.endsWith('key-0001'));
  // Requests sent together are separate calls, not attempts: no waits between them, and listed by path.
  const sent = c.any_order ? [...recorded].sort((a, b) => a.path.localeCompare(b.path)) : recorded;
  const measured = c.any_order ? [] : recorded.slice(1).map((r, i) => r.at - recorded[i]!.at);
  const delays = measured.map((_, i) => {
    const reply = c.replies[i]!;
    const retryAfter = 'body' in reply && reply.body && typeof reply.body === 'object' ? ((reply.body as { error?: { retry_after?: number } }).error?.retry_after ?? null) : null;
    return retryAfter ? { min_ms: retryAfter * 1000, max_ms: retryAfter * 1000 } : backoff(i);
  });
  return {
    measured,
    expect: {
      requests: sent.map(({ at: _at, headers, ...r }) => {
        const { 'idempotency-key': _k, ...rest } = headers;
        return { ...r, headers: rest };
      }),
      idempotency_key: key === null ? null : key === given ? key : 'any',
      delays,
      outcome,
    },
  };
}

export async function clientVectors() {
  const cases: ClientCase[] = [];
  for (const c of CASES) {
    const { expect, measured } = await runClientCase(c);
    measured.forEach((ms, i) => {
      const d = expect.delays[i]!;
      if (ms < d.min_ms - 5 || ms > d.max_ms + 400) throw new Error(`${c.name}: wait ${i} took ${ms} ms, outside ${d.min_ms}..${d.max_ms}`);
    });
    cases.push({ ...c, expect });
  }
  return {
    note:
      'Each case calls the reference iSnap backend with a fake transport that answers replies in order (body is sent as JSON, text as it stands; {network_error: true} means the connection failed). The calls (call.method and call.args) and their results are those of the reference backend (lib/backend/isnap, the InboxBackend interface) on top of its client, not of the bare client: run these cases against your backend layer, or a thin adapter (also for a call your backend does not have, such as checkKey or getLine), and compare results in its shapes (for example markRead gives {readAt, markedCount}, lineHealth a LineHealthView, getMessage null for a 404, lookup pending: true for a 202). The answers with content are what iSnap sends: every field of the public schema (kit/isnap/openapi.subset.json), typed as it says (arrays as arrays), and each nullable field set in one object and null in another, so your models must accept them, and serve a null as null where the view has one (a queue item with no text has the body "", and a subscription with no events the list []); a message or a chat is kept with every field (unknown fields too). A text cut inside an emoji (half a surrogate pair) is U+FFFD here: a version that keeps the half replaces it before it compares (PORTING.md P-55). The attention, participants and lineConfig answers have one field more, added_later, that the contract does not name: the results leave it out (PORTING.md P-6). A line\'s metadata is kept and sent back as it is, texts that look like dates included. An answer whose required list is missing or null is the error invalid_response with the status of the answer, never an empty list. Each list comes from its own key: GET /v1/lines/my {lines} (checkKey gives a KeyCheck, listLines and getLine the line as PORTING.md P-63 stores it, capabilities an array of names or null), GET /v1/attention {entries}, GET /v1/webhooks {webhooks} (WebhookView), deliveries {items} (DeliveryView, never request_body_snippet), participants {items}, the queue {summary, items} (QueuePage, waiting_by_reason as an object, each item cancellable: false since the caller decides it), the score history {items} (ScorePoint) and the report {items} (LineReportView); the settings come under config (LineConfigView, its own activity_curve and not default_activity_curve), and the quota is flat (QuotaView). GET /v1/health answers a bare body, without the envelope, on 200 and on 503 (status degraded is an answer, not an error); apiStatus gives {status, version}. A case with any_order: true (apiStatus) sends its requests together: its replies name their path, so answer each request with the unused reply for its path, compare the requests sorted by path, and expect no delays (the requests are separate calls, not attempts). requests lists what the client sent: method, path, query, body, and the headers that are part of the contract (authorization, accept, content-type); User-Agent is free (send imessage-inbox-<lang>/<version>). idempotency_key is the Idempotency-Key header, the same on every attempt of a call: the given value, "any" for one the client makes itself (every POST, PATCH and DELETE gets one), or null when none is sent (GET). delays are the waits between attempts, as bounds: 250 ms x 2^n plus up to 100 ms of jitter, or exactly retry_after seconds for a 429 that states one. outcome is the method result, or the error the server passes on: status (0 for a connection failure), code, kind, retry_after (seconds, as iSnap sent it), issues (path segments joined with "."), trace_id and request_id (from the envelope). iSnap\'s message is never kept. The base URL is ' + BASE_URL + ' and the key ' + KEY.slice(0, 15) + '... (64 zeros, fake).',
    base_url: BASE_URL,
    api_key: KEY,
    cases,
  };
}
