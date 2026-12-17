import { describe, expect, it } from 'vitest';
import { buildSeed } from '@/lib/backend/demo/seed';
import { createRng, IdMaker } from '@/lib/backend/demo/ids';
import { canAttach, canMarkRead, canReact, canRecordVoice, canRemoveReaction, canReply, canSend, canStartConversation, canType, canUseEffect, lookupFromLine, REASONS } from '@/lib/gating';
import { messageFromRemote } from '@/lib/events/map';
import { message } from '../helpers/runtime';
import type { ChatView, LineView } from '@/lib/view';

const seed = buildSeed(new IdMaker(createRng(1)), Date.parse('2026-12-01T12:00:00Z'));
const L = seed.ref.lines;

function lineView(id: string, extra: Partial<LineView> = {}): LineView {
  const l = seed.lines.find((x) => x.id === id)!;
  return {
    id: l.id,
    phone_number: l.phone_number,
    billing_tier: l.billing_tier,
    byod: l.byod,
    shared: l.shared,
    test_line: l.test_line,
    inbound_only: l.inbound_only,
    capabilities: l.capabilities as string[],
    status: l.status,
    cancel_at: l.cancel_at ?? null,
    pending_variant: l.pending_variant ?? null,
    label: null,
    health_score: null,
    protection: null,
    in_list: true,
    ended: false,
    owned_since: null,
    apple_id_flagged: false,
    last_line_event: null,
    runtime_capabilities: l.health.kind === 'byod' ? l.health.caps : null,
    in_attention: false,
    unread: 0,
    ...extra,
  };
}

function chatView(handle: string, extra: Partial<ChatView> = {}): ChatView {
  return {
    id: 'chat_x', line_id: 'line_x', contact_handle: handle, is_group: false, member_count: null, outbound_number: null,
    last_message_at: '2026-12-01T10:00:00Z', health: null, unread: 0, last_read_at: null, contact_name: null, preview: null,
    last_service: 'iMessage', binding_released_at: null, hidden_by_owned_since: false, ...extra,
  };
}

const sentImessage = messageFromRemote(message({ status: 'delivered', service: 'iMessage', sent_at: '2026-12-01T10:00:01Z' }));
const queued = messageFromRemote(message({ status: 'queued', service: null }));
const sms = messageFromRemote(message({ status: 'sent', service: 'SMS' }));
const device = { ...sentImessage, origin: 'device' as const };

describe('demo capability fixtures follow the docs', () => {
  it('the four device features share one value; typing_out shares it or is disabled; lookup_probe is active when they are', () => {
    for (const l of seed.lines) {
      if (l.health.kind !== 'byod') continue;
      const c = l.health.caps;
      const four = [c.reactions_out, c.reaction_remove_out, c.mark_read_out, c.effects];
      expect(new Set(four).size).toBe(1);
      expect([four[0], 'disabled']).toContain(c.typing_out);
      if (four[0] === 'active') expect(c.lookup_probe).toBe('active');
    }
  });
});

describe('gating matrix', () => {
  const avery = chatView('+12025550110');
  const iphone = lineView(L.iphone);
  const android = lineView(L.android);
  const degraded = lineView(L.byodMac);
  const noSms = lineView(L.byodNoSms);
  const inbound = lineView(L.inbound);
  const shared = lineView(L.shared);

  it('iPhone line: every feature', () => {
    const ctx = { line: iphone, chat: avery };
    expect(canSend(ctx).allowed).toBe(true);
    expect(canReact(ctx, sentImessage).allowed).toBe(true);
    expect(canRemoveReaction(ctx, sentImessage).allowed).toBe(true);
    expect(canType(ctx).allowed).toBe(true);
    expect(canMarkRead(ctx)).toEqual({ allowed: true, notes: [] });
    expect(canUseEffect(ctx, { body: 'hi', hasAttachment: false }).allowed).toBe(true);
    expect(canRecordVoice(ctx).allowed).toBe(true);
    expect(canAttach(ctx).allowed).toBe(true);
    expect(lookupFromLine(iphone)).toBe(true);
  });

  it('Android line: no reactions on SMS/RCS, no typing out, no read receipts, no effects', () => {
    const ctx = { line: android, chat: chatView('+12025550112', { last_service: 'RCS' }) };
    expect(canSend(ctx).allowed).toBe(true);
    expect(canReact(ctx, sms)).toMatchObject({ allowed: false, reason: REASONS.notImessage });
    expect(canType(ctx)).toMatchObject({ allowed: false, reason: REASONS.typingAndroid });
    expect(canMarkRead(ctx).allowed).toBe(false);
    expect(canUseEffect(ctx, { body: 'hi', hasAttachment: false }).allowed).toBe(false);
    expect(canRecordVoice(ctx).allowed).toBe(false);
  });

  it('BYOD Mac with device features degraded: reactions, typing, effects, voice off; reply as an ordinary message; marks read here only', () => {
    const ctx = { line: degraded, chat: chatView('+12025550118') };
    expect(canReact(ctx, sentImessage)).toMatchObject({ allowed: false, reason: REASONS.reactionsOff });
    expect(canType(ctx)).toMatchObject({ allowed: false, reason: REASONS.typingOff });
    expect(canUseEffect(ctx, { body: 'hi', hasAttachment: false })).toMatchObject({ allowed: false, reason: REASONS.effectsOff });
    expect(canRecordVoice(ctx).allowed).toBe(false);
    expect(canReply(ctx)).toEqual({ allowed: true, notes: [REASONS.replyPlain] });
    expect(canMarkRead(ctx)).toEqual({ allowed: true, notes: [REASONS.hereOnly] });
    expect(lookupFromLine(degraded)).toBe(false);
  });

  it('BYOD Mac with typing off and no SMS: only typing is off; SMS contacts are refused with a reason', () => {
    const rowan = { line: noSms, chat: chatView('+12025550119') };
    expect(canType(rowan)).toMatchObject({ allowed: false, reason: REASONS.typingOff });
    expect(canReact(rowan, sentImessage).allowed).toBe(true);
    expect(canUseEffect(rowan, { body: 'hi', hasAttachment: false }).allowed).toBe(true);
    expect(canSend(rowan).notes).toContain(REASONS.noSmsNote);
    expect(canSend(rowan).notes.some((n) => n.startsWith('Queued and held messages fail when the line ends'))).toBe(true);
    const sage = { line: noSms, chat: chatView('+12025550120', { last_service: 'SMS' }) };
    expect(canSend(sage)).toMatchObject({ allowed: false, reason: REASONS.noSmsContact });
    expect(canStartConversation({ line: noSms, chat: null, to: '+12025550151', lookup: { imessage: false } }).allowed).toBe(false);
    expect(lookupFromLine(noSms)).toBe(true);
  });

  it('inbound-only line: decided by chat.health.last_inbound_at, never by the local store', () => {
    const wrote = { line: inbound, chat: chatView('+12025550121', { health: { status: 'healthy', reason: null, unanswered_outbound: 0, last_inbound_at: '2026-12-01T09:00:00Z', last_outbound_at: null } }) };
    expect(canSend(wrote)).toEqual({ allowed: true, notes: [] });
    // No health (or none recorded): allowed with a note; the API's 403 decides.
    expect(canSend({ line: inbound, chat: chatView('+12025550150') })).toEqual({ allowed: true, notes: [REASONS.inboundOnlyNote] });
    expect(canStartConversation({ line: inbound, chat: null, to: '+12025550150' }).notes).toContain(REASONS.inboundOnlyNewNote);
  });

  it('shared line: no typing, no effects, marks read here only', () => {
    const ctx = { line: shared, chat: chatView('+12025550122') };
    expect(canType(ctx)).toMatchObject({ allowed: false, reason: REASONS.typingShared });
    expect(canUseEffect(ctx, { body: 'hi', hasAttachment: false })).toMatchObject({ allowed: false, reason: REASONS.effectsShared });
    expect(canMarkRead(ctx).notes).toEqual([REASONS.hereOnly]);
  });

  it('groups and email handles are read-only, with reasons', () => {
    expect(canSend({ line: iphone, chat: chatView('+12025550113', { is_group: true }) })).toMatchObject({ allowed: false, reason: REASONS.group });
    expect(canSend({ line: iphone, chat: chatView('finley@example.com') })).toMatchObject({ allowed: false, reason: REASONS.email });
  });

  it('parent_not_yet_acked: off until sent on API messages, always off on device-typed ones', () => {
    const ctx = { line: iphone, chat: avery };
    expect(canReact(ctx, queued)).toMatchObject({ allowed: false, reason: REASONS.waitSent });
    expect(canReact(ctx, { ...queued, status: 'sent', service: 'iMessage' }).allowed).toBe(true);
    expect(canReact(ctx, device)).toMatchObject({ allowed: false, reason: REASONS.deviceTyped });
  });

  it('permanent 422 codes disable; others do not', () => {
    expect(canReact({ line: iphone, chat: avery, refused: new Set(['reaction_recipient_unsupported']) }, sentImessage).allowed).toBe(false);
    expect(canReact({ line: iphone, chat: avery, refused: new Set(['parent_not_yet_acked']) }, sentImessage).allowed).toBe(true);
    expect(canMarkRead({ line: iphone, chat: avery, refused: new Set(['sms_read_receipt_not_supported']) }).allowed).toBe(false);
    expect(canType({ line: iphone, chat: avery, refused: new Set(['sms_typing_not_supported']) }).allowed).toBe(false);
  });

  it('protection and line state', () => {
    expect(canSend({ line: { ...iphone, protection: { state: 'paused', reason: null, still_sending: 'none', changed_at: null } }, chat: avery }).allowed).toBe(false);
    expect(canStartConversation({ line: { ...iphone, protection: { state: 'paused', reason: null, still_sending: 'replies', changed_at: null } }, chat: null, to: '+12025550150' }).reason).toBe(REASONS.paused);
    expect(canSend({ line: { ...iphone, status: 'reserved' }, chat: avery }).reason).toBe(REASONS.reserved);
    expect(canSend({ line: { ...iphone, ended: true }, chat: avery }).reason).toBe(REASONS.ended);
  });
});
