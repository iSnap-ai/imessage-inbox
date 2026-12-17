import type { RemoteChat, RemoteLine, RemoteMessage } from '@/lib/backend/types';
import type { AttentionEntry, CapabilityState } from '@/lib/view';
import type { IdMaker } from './ids';
import { placeholderCaf, placeholderPdf, placeholderPng } from './assets';

/**
 * Demo seed (spec §4.4). Every name is invented, every number is in
 * +1 202 555-0100 to 0199, and emails use example.com. The seed covers each
 * case the UI must handle: six line kinds, held and failed messages, groups,
 * an email handle, opted-out and at-risk chats, and files.
 *
 * Capability fixtures follow the docs' device-feature rules: reactions_out,
 * reaction_remove_out, mark_read_out and effects always share one value;
 * typing_out shares it or is `disabled` alone (typing turned off on the
 * device); lookup_probe is active when the four are; sms_fallback varies on
 * its own.
 */

export type Uses = 'iMessage' | 'SMS' | 'RCS';

export interface DemoContact {
  handle: string;
  name: string | null;
  uses: Uses;
  /** Sends to this contact are held for quiet hours in their time. */
  night?: boolean;
}

export interface DemoLine extends RemoteLine {
  health:
    | { kind: 'byod'; state: string; device_state: string; caps: Record<string, CapabilityState>; apple_id_flagged: boolean }
    | { kind: 'rental'; state: string }
    | { kind: 'not_exposed' };
  limits: { new: number; known: number; total: number; hourly: number; minute: number; replies: number };
  used: { new: number; known: number; total: number; hourly: number; minute: number; replies: number };
  timezone: string;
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

export interface DemoSeed {
  lines: DemoLine[];
  chats: DemoChat[];
  messages: DemoMessage[];
  contacts: DemoContact[];
  files: DemoFile[];
  attention: AttentionEntry[];
  /** Handy references for the simulator and tests. */
  ref: { lines: Record<'iphone' | 'android' | 'byodMac' | 'byodNoSms' | 'inbound' | 'shared', string>; releasedContact: string };
}

/** The demo's "night" contact lives here: quiet-hours holds are counted in their time. */
export const NIGHT_ZONE = 'America/Los_Angeles';

/** The next whole hour `hour`:00 in a time zone, as an ISO time. */
export function nextLocalHour(hour: number, timeZone: string, from = Date.now()): string {
  const start = Math.ceil(from / 3600_000) * 3600_000;
  for (let t = start; t < start + 48 * 3600_000; t += 3600_000) {
    const h = Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(t));
    if (h === hour) return new Date(t).toISOString();
  }
  return new Date(start + 8 * 3600_000).toISOString();
}

const ACTIVE_FOUR = ['reactions_out', 'reaction_remove_out', 'mark_read_out', 'effects'] as const;

function byodCaps(four: CapabilityState, overrides: Partial<Record<string, CapabilityState>>): Record<string, CapabilityState> {
  const caps: Record<string, CapabilityState> = {};
  for (const k of ACTIVE_FOUR) caps[k] = four;
  caps.typing_out = four;
  caps.lookup_probe = four;
  caps.sms_fallback = 'active';
  caps.send_attachment = 'active';
  caps.reactions_in = 'active';
  caps.read_receipts_in = 'active';
  caps.typing_in = 'active';
  return { ...caps, ...(overrides as Record<string, CapabilityState>) };
}

export function buildSeed(ids: IdMaker, now: number): DemoSeed {
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  const later = (minutes: number) => new Date(now + minutes * 60_000).toISOString();

  const L = {
    iphone: ids.id('line'),
    android: ids.id('line'),
    byodMac: ids.id('line'),
    byodNoSms: ids.id('line'),
    inbound: ids.id('line'),
    shared: ids.id('line'),
  };

  const imessageLimits = { new: 50, known: 200, total: 600, hourly: 60, minute: 6, replies: 100 };
  const androidLimits = { new: 30, known: 150, total: 400, hourly: 40, minute: 5, replies: 80 };
  const baseLine = (id: string, created: number): Omit<DemoLine, 'phone_number' | 'billing_tier' | 'health'> => ({
    id,
    byod: false,
    shared: false,
    test_line: false,
    inbound_only: false,
    capabilities: ['imessage', 'sms'],
    status: 'active',
    cancel_at: null,
    pending_variant: null,
    metadata: null,
    health_score: { score: 18, band: 'low', top_factors: [{ id: 'quota_headroom', label: 'Plenty of room in the sending limits' }] },
    created_at: at(created),
    limits: imessageLimits,
    used: { new: 12, known: 30, total: 80, hourly: 14, minute: 0, replies: 9 },
    timezone: 'America/New_York',
  });

  const lines: DemoLine[] = [
    { ...baseLine(L.iphone, 90 * 24 * 60), phone_number: '+12025550100', billing_tier: 'rental_iphone', health: { kind: 'not_exposed' } },
    {
      ...baseLine(L.android, 80 * 24 * 60),
      phone_number: '+12025550101',
      billing_tier: 'rental_android',
      capabilities: ['sms', 'rcs'],
      health: { kind: 'rental', state: 'active' },
      limits: androidLimits,
      used: { new: 4, known: 10, total: 22, hourly: 3, minute: 0, replies: 2 },
      timezone: 'America/Chicago',
    },
    {
      ...baseLine(L.byodMac, 60 * 24 * 60),
      phone_number: '+12025550102',
      billing_tier: 'byod_imessage',
      byod: true,
      health_score: {
        score: 61,
        band: 'medium',
        top_factors: [{ id: 'private_api_attention', label: 'Device features are not working reliably' }],
      },
      health: { kind: 'byod', state: 'degraded', device_state: 'degraded', caps: byodCaps('degraded', { typing_in: 'disabled' }), apple_id_flagged: false },
      used: { new: 41, known: 60, total: 500, hourly: 50, minute: 1, replies: 20 },
    },
    {
      ...baseLine(L.byodNoSms, 40 * 24 * 60),
      phone_number: '+12025550103',
      billing_tier: 'byod_imessage',
      byod: true,
      cancel_at: later(9 * 24 * 60),
      health: {
        kind: 'byod',
        state: 'active',
        device_state: 'online',
        caps: byodCaps('active', { typing_out: 'disabled', sms_fallback: 'disabled', read_receipts_in: 'disabled', typing_in: 'disabled' }),
        apple_id_flagged: false,
      },
    },
    {
      ...baseLine(L.inbound, 30 * 24 * 60),
      phone_number: '+12025550104',
      billing_tier: 'rental_iphone',
      inbound_only: true,
      pending_variant: { inbound_only: false, effective_at: later(5 * 24 * 60) },
      health: { kind: 'not_exposed' },
    },
    {
      ...baseLine(L.shared, 20 * 24 * 60),
      phone_number: '',
      billing_tier: 'shared_imessage',
      shared: true,
      capabilities: ['imessage'],
      health_score: null,
      health: { kind: 'not_exposed' },
    },
  ];

  const contacts: DemoContact[] = [
    { handle: '+12025550110', name: 'Avery Example', uses: 'iMessage' },
    { handle: '+12025550111', name: 'Blake Sample', uses: 'SMS' },
    { handle: '+12025550112', name: 'Casey Placeholder', uses: 'RCS' },
    { handle: '+12025550113', name: 'Drew Demo', uses: 'iMessage' },
    { handle: '+12025550114', name: 'Emery Mock', uses: 'iMessage' },
    { handle: 'finley@example.com', name: null, uses: 'iMessage' },
    { handle: '+12025550115', name: 'Jordan Fictional', uses: 'iMessage', night: true },
    { handle: '+12025550116', name: 'Morgan Test', uses: 'iMessage' },
    { handle: '+12025550117', name: 'Riley Invented', uses: 'iMessage' },
    { handle: '+12025550118', name: 'Quinn Madeup', uses: 'iMessage' },
    { handle: '+12025550119', name: 'Rowan Pretend', uses: 'iMessage' },
    { handle: '+12025550120', name: 'Sage Notreal', uses: 'SMS' },
    { handle: '+12025550121', name: 'Taylor Imaginary', uses: 'iMessage' },
    { handle: '+12025550122', name: 'Parker Fake', uses: 'iMessage' },
    { handle: '+12025550123', name: null, uses: 'iMessage' },
    // Numbers with no chat, for New conversation and lookup.
    { handle: '+12025550150', name: null, uses: 'iMessage' },
    { handle: '+12025550151', name: null, uses: 'SMS' },
  ];

  const files: DemoFile[] = [];
  const file = (f: Omit<DemoFile, 'id' | 'size_bytes' | 'status' | 'warnings' | 'uploaded_at'> & { bytes: Uint8Array }): DemoFile => {
    const out: DemoFile = { ...f, id: ids.id('att'), size_bytes: f.bytes.length, status: 'ready', uploaded_at: f.created_at, warnings: [] };
    files.push(out);
    return out;
  };

  const chats: DemoChat[] = [];
  const messages: DemoMessage[] = [];
  const healthy = (lastInbound: string | null, lastOutbound: string | null): RemoteChat['health'] => ({
    status: 'healthy',
    reason: null,
    unanswered_outbound: 0,
    last_inbound_at: lastInbound,
    last_outbound_at: lastOutbound,
  });
  const chat = (lineId: string, handle: string, extra: Partial<DemoChat> = {}): DemoChat => {
    const c: DemoChat = {
      id: ids.id('chat'),
      line_id: lineId,
      contact_handle: handle,
      is_group: false,
      member_count: null,
      outbound_number: null,
      last_message_at: at(0),
      health: healthy(null, null),
      members: [handle],
      ...extra,
    };
    chats.push(c);
    return c;
  };
  const lineNumber = (lineId: string) => lines.find((l) => l.id === lineId)?.phone_number ?? '';
  const msg = (
    c: DemoChat,
    direction: 'inbound' | 'outbound',
    minutesAgo: number,
    body: string | null,
    extra: Partial<DemoMessage> = {},
  ): DemoMessage => {
    const created = at(minutesAgo);
    const service = (extra.service as string | null | undefined) ?? 'iMessage';
    const own = c.outbound_number ?? lineNumber(c.line_id);
    const status = extra.status ?? (direction === 'inbound' ? 'delivered' : 'read');
    const m: DemoMessage = {
      id: ids.id('msg'),
      line_id: c.line_id,
      chat_id: c.id,
      origin: 'api',
      direction,
      kind: 'message',
      to: direction === 'outbound' ? c.contact_handle : own,
      from: direction === 'inbound' ? c.contact_handle : own,
      body,
      channel: 'auto',
      service,
      status,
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
      created_at: created,
      queued_at: direction === 'outbound' ? created : null,
      sent_at: direction === 'outbound' && ['sent', 'delivered', 'read'].includes(status) ? created : null,
      delivered_at: direction === 'inbound' || ['delivered', 'read'].includes(status) ? created : null,
      read_at: direction === 'outbound' && status === 'read' ? at(minutesAgo - 1) : null,
      failed_at: null,
      cancelled_at: null,
      error_code: null,
      error_message: null,
      ...extra,
    };
    messages.push(m);
    if (created > c.last_message_at || c.last_message_at === at(0)) c.last_message_at = created;
    return m;
  };
  const fixLast = (c: DemoChat) => {
    const own = messages.filter((m) => m.chat_id === c.id).map((m) => m.created_at);
    c.last_message_at = own.sort().at(-1) ?? c.last_message_at;
  };

  // iPhone line ───────────────────────────────────────────────────────────────
  const avery = chat(L.iphone, '+12025550110');
  const a1 = msg(avery, 'inbound', 2 * 24 * 60, 'Hi! Is the 3 PM slot still open on Thursday?');
  msg(avery, 'outbound', 2 * 24 * 60 - 5, 'It is. Want me to book it for you?');
  const a3 = msg(avery, 'inbound', 2 * 24 * 60 - 7, 'Yes please');
  a3.reactions = [{ reaction_type: 'love', reaction_emoji: null, from_handle: '+12025550100', direction: 'outbound', created_at: at(2 * 24 * 60 - 8) }];
  const a4 = msg(avery, 'outbound', 2 * 24 * 60 - 9, 'Done. See you Thursday.', { reply_to_message_id: a1.id });
  a4.reactions = [{ reaction_type: 'like', reaction_emoji: null, from_handle: '+12025550110', direction: 'inbound', created_at: at(2 * 24 * 60 - 10) }];
  msg(avery, 'outbound', 26 * 60, 'Reminder: your appointment is tomorrow at 3 PM.', { effect: { type: 'bubble', name: 'gentle' } });
  msg(avery, 'inbound', 30, 'Thanks! Quick question about parking.');
  avery.health = healthy(at(30), at(26 * 60));
  fixLast(avery);

  const blake = chat(L.iphone, '+12025550111');
  msg(blake, 'inbound', 5 * 60, 'Can you text me the address?', { service: 'SMS' });
  msg(blake, 'outbound', 4 * 60, 'Sure: 100 Example Street, Suite 2.', { service: 'SMS', status: 'sent', delivered_at: null, read_at: null });
  blake.health = healthy(at(5 * 60), at(4 * 60));
  fixLast(blake);

  const group = chat(L.iphone, '+12025550113', { is_group: true, member_count: 3, health: null, members: ['+12025550113', '+12025550114'] });
  msg(group, 'inbound', 3 * 60, "Who's bringing snacks on Saturday?");
  msg(group, 'inbound', 2 * 60 + 50, 'I can bring fruit.', { from: '+12025550114' });
  fixLast(group);

  const email = chat(L.iphone, 'finley@example.com', { health: null });
  msg(email, 'inbound', 24 * 60 + 40, 'Sent from my tablet: see you at the open house.');
  fixLast(email);

  const jordan = chat(L.iphone, '+12025550115');
  msg(jordan, 'outbound', 3 * 24 * 60 - 60, 'Following up on the quote we sent last week.', { status: 'delivered' });
  msg(jordan, 'outbound', 2 * 24 * 60 - 120, 'Just checking in again. Happy to answer questions.', { status: 'delivered' });
  msg(jordan, 'outbound', 10, 'Are you still interested in the spring dates?', {
    status: 'scheduled',
    scheduled_for: nextLocalHour(9, NIGHT_ZONE, now),
    schedule_reason: 'quiet_hours',
    sent_at: null,
    delivered_at: null,
    read_at: null,
  });
  msg(jordan, 'outbound', 5, 'One last note from us: the offer stays open.', {
    status: 'scheduled',
    scheduled_for: null,
    schedule_reason: 'followup_backoff',
    sent_at: null,
    delivered_at: null,
    read_at: null,
  });
  jordan.health = { status: 'at_risk', reason: 'no_reply_streak', unanswered_outbound: 3, last_inbound_at: at(12 * 24 * 60), last_outbound_at: at(5) };
  fixLast(jordan);

  const morgan = chat(L.iphone, '+12025550116');
  msg(morgan, 'outbound', 26 * 60, 'Our spring newsletter is out.', { status: 'delivered' });
  msg(morgan, 'inbound', 25 * 60, 'STOP');
  morgan.health = { status: 'opted_out', reason: 'opt_out_keyword', unanswered_outbound: 0, last_inbound_at: at(25 * 60), last_outbound_at: at(26 * 60) };
  fixLast(morgan);

  const riley = chat(L.iphone, '+12025550117');
  const png = file({ filename: 'floor-plan.png', content_type: 'image/png', duration_ms: null, bytes: placeholderPng(), created_at: at(26 * 60), expires_at: later(46 * 60) });
  msg(riley, 'outbound', 26 * 60 - 1, "Here's the floor plan.", {
    attachments: [{ id: png.id, content_type: png.content_type, filename: png.filename, size_bytes: png.size_bytes, duration_ms: null }],
  });
  const pdf = file({ filename: 'signed-form.pdf', content_type: 'application/pdf', duration_ms: null, bytes: placeholderPdf(), created_at: at(70 * 60), expires_at: later(2 * 60) });
  msg(riley, 'inbound', 70 * 60 - 1, 'Signed form attached.', {
    attachments: [{ id: pdf.id, content_type: pdf.content_type, filename: pdf.filename, size_bytes: pdf.size_bytes, duration_ms: null }],
  });
  const caf = file({ filename: 'Audio Message.caf', content_type: 'audio/x-caf', duration_ms: null, bytes: placeholderCaf(), created_at: at(6 * 60), expires_at: later(66 * 60) });
  msg(riley, 'inbound', 6 * 60, null, {
    kind: 'voice',
    attachments: [{ id: caf.id, content_type: caf.content_type, filename: caf.filename, size_bytes: caf.size_bytes, duration_ms: null }],
  });
  msg(riley, 'outbound', 60, 'Got it, thank you! I will review it tonight.', {
    status: 'failed',
    sent_at: null,
    delivered_at: null,
    read_at: null,
    failed_at: at(58),
    error_code: 'no_terminal_ack',
    error_message: 'The device accepted the message but never reported an outcome.',
  });
  riley.health = healthy(at(6 * 60), at(60));
  fixLast(riley);

  // Android line ──────────────────────────────────────────────────────────────
  const casey = chat(L.android, '+12025550112');
  msg(casey, 'inbound', 24 * 60 + 20, 'Running 10 min late, sorry!', { service: 'RCS' });
  msg(casey, 'outbound', 24 * 60 + 15, 'No problem, thanks for the heads-up.', { service: 'RCS', status: 'sent', delivered_at: null, read_at: null });
  casey.health = healthy(at(24 * 60 + 20), at(24 * 60 + 15));
  fixLast(casey);

  // BYOD Mac, degraded ────────────────────────────────────────────────────────
  const quinn = chat(L.byodMac, '+12025550118');
  msg(quinn, 'inbound', 4 * 60, 'Is the Mac line working today?');
  msg(quinn, 'outbound', 4 * 60 - 3, 'Yes, all good here.', { status: 'delivered' });
  quinn.health = healthy(at(4 * 60), at(4 * 60 - 3));
  fixLast(quinn);

  // BYOD Mac, typing off, no SMS ──────────────────────────────────────────────
  const rowan = chat(L.byodNoSms, '+12025550119');
  msg(rowan, 'inbound', 3 * 60, 'Hello from the other line.');
  rowan.health = healthy(at(3 * 60), null);
  fixLast(rowan);

  const sage = chat(L.byodNoSms, '+12025550120');
  msg(sage, 'inbound', 3 * 24 * 60 - 30, 'ok', { service: 'SMS' });
  msg(sage, 'outbound', 2 * 24 * 60, 'Your order shipped.', {
    status: 'failed',
    service: null,
    sent_at: null,
    delivered_at: null,
    read_at: null,
    failed_at: at(2 * 24 * 60 - 1),
    error_code: null,
  });
  sage.health = healthy(at(3 * 24 * 60 - 30), at(2 * 24 * 60));
  fixLast(sage);

  // Inbound-only line ─────────────────────────────────────────────────────────
  const taylor = chat(L.inbound, '+12025550121');
  msg(taylor, 'inbound', 60, 'I saw your listing. Is it still available?');
  taylor.health = healthy(at(60), null);
  fixLast(taylor);

  // Shared line ───────────────────────────────────────────────────────────────
  const parker = chat(L.shared, '+12025550122', { outbound_number: '+12025550190' });
  msg(parker, 'inbound', 2 * 60, 'Hey, got your message.');
  msg(parker, 'outbound', 2 * 60 - 4, 'Great, talk soon.', { status: 'delivered' });
  parker.health = healthy(at(2 * 60), at(2 * 60 - 4));
  fixLast(parker);

  const hayden = chat(L.shared, '+12025550123', { outbound_number: null });
  msg(hayden, 'outbound', 5 * 60, 'Welcome! Reply here anytime.', { status: 'sent', delivered_at: null, read_at: null });
  hayden.health = healthy(null, at(5 * 60));
  fixLast(hayden);

  const attention: AttentionEntry[] = [
    { line_id: L.byodMac, phone_number: '+12025550102', ownership: 'byod', since: at(90), reasons: ['device_degraded'], detail_withheld: false },
  ];

  return { lines, chats, messages, contacts, files, attention, ref: { lines: L, releasedContact: '+12025550122' } };
}
