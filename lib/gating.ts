import type { ChatView, LineView, MessageView } from './view';
import { isE164, isEmail, normalizeHandle } from './phone';
import { PERMANENT_422 } from './copy/errors';

/**
 * Capability gating (spec §4.11). One pure function per action returns
 * whether it is allowed and, when not, the reason to show next to the
 * disabled control. A control is never hidden silently. `notes` explain an
 * allowed action that behaves differently.
 *
 * BYOD capability names and meanings: docs sending-messages "Device
 * features", and ByodLineHealth.runtime_capabilities. Capabilities are
 * reported about every 30 s, so the API can still refuse: only permanent
 * 422 codes disable a control afterwards (`refused`).
 */
export interface Gate {
  allowed: boolean;
  reason?: string;
  notes: string[];
}

export interface GateContext {
  line: LineView;
  /** null for a new conversation. */
  chat: ChatView | null;
  /** The recipient of a new conversation. */
  to?: string;
  /** The latest lookup answer for the contact, when there is one. */
  lookup?: { imessage: boolean | null } | null;
  trialKey?: boolean;
  /** Permanent refusal codes already seen for this chat or message. */
  refused?: ReadonlySet<string>;
}

const allow = (...notes: (string | false | null | undefined)[]): Gate => ({ allowed: true, notes: notes.filter((n): n is string => Boolean(n)) });
const deny = (reason: string): Gate => ({ allowed: false, reason, notes: [] });

/** Android: rental_android or byod_android, or a test line that can send RCS. Every other line is an iMessage line. */
export function isAndroidLine(l: LineView): boolean {
  return l.billing_tier === 'rental_android' || l.billing_tier === 'byod_android' || (l.test_line && l.capabilities.includes('rcs'));
}

export function isImessageLine(l: LineView): boolean {
  return !isAndroidLine(l);
}

/** A BYOD device feature is usable. Non-BYOD lines, and BYOD lines not yet read, count as usable: the API decides. */
export function capActive(l: LineView, name: string): boolean {
  if (!l.byod) return true;
  return (l.runtime_capabilities?.[name] ?? 'active') === 'active';
}

function handleOf(ctx: GateContext): string {
  return ctx.chat?.contact_handle ?? ctx.to ?? '';
}

function knownNotImessage(ctx: GateContext): boolean {
  if (ctx.lookup?.imessage === false) return true;
  return ctx.chat?.last_service === 'SMS' || ctx.chat?.last_service === 'RCS';
}

const date = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export const REASONS = {
  ended: 'This line was terminated.',
  reserved: 'This line is not ready to send yet.',
  inactive: 'This line is not active, so it cannot send.',
  group: 'iSnap does not send to group chats.',
  email: 'iSnap can only send to phone numbers.',
  stillSendingNone: 'iSnap has stopped all sending on this line for now.',
  paused: 'iSnap has paused new conversations on this line.',
  noSmsContact: 'This line sends only iMessage, and this contact does not use iMessage.',
  inboundOnlyNote: 'This line can only answer people who wrote to it first.',
  inboundOnlyNewNote: 'This line can only answer people who wrote to it first. iSnap refuses the send if this person never wrote.',
  noSmsNote: 'This line sends only iMessage.',
  notImessage: 'Reactions work only on iMessage messages.',
  manyFiles: 'You cannot react to a message with several files.',
  deviceTyped: "Reactions to messages typed on the line's device are not reported, so they are off.",
  waitSent: 'Wait until it is sent.',
  longHandle: 'This contact cannot receive reactions.',
  reactionsOff: "Reactions are not working on this line's Mac right now.",
  removeOff: "Removing a reaction is not working on this line's Mac right now.",
  typingAndroid: 'Typing indicators work only on iMessage lines.',
  typingShared: 'Shared lines do not show your typing.',
  typingHandle: 'Typing indicators need a phone number.',
  typingOff: "Typing is turned off on this line's device.",
  receiptsAndroid: 'Read receipts work only on iMessage lines.',
  receiptsHandle: 'Read receipts need a phone number.',
  hereOnly: 'Marks read here only',
  effectsAndroid: 'Effects work only on iMessage lines.',
  effectsShared: 'Effects do not show on shared lines.',
  effectsBody: 'Effects need text and no file.',
  effectsOff: "Effects are not working on this line's Mac right now.",
  voice: 'Voice notes need an iPhone line, or a Mac line whose device features work.',
  attachTrial: 'A trial can only send text.',
  attachOff: "Files are turned off on this line's device.",
  cardHandle: 'A contact card needs a phone number.',
  replyPlain: 'Goes as an ordinary message on this line.',
} as const;

/** Send or reply in an existing chat, or to `to` in a new conversation. */
export function canSend(ctx: GateContext): Gate {
  const { line, chat } = ctx;
  if (line.ended) return deny(REASONS.ended);
  if (line.status === 'reserved') return deny(REASONS.reserved);
  if (line.status !== 'active') return deny(REASONS.inactive);
  if (chat?.is_group) return deny(REASONS.group);
  const handle = handleOf(ctx);
  if (handle && isEmail(handle)) return deny(REASONS.email);
  if (line.protection?.still_sending === 'none') return deny(REASONS.stillSendingNone);

  const noSms = line.byod && isImessageLine(line) && !capActive(line, 'sms_fallback');
  if (noSms && knownNotImessage(ctx)) return deny(REASONS.noSmsContact);

  // Inbound-only lines: never decided from the local store. A contact may
  // have written before this inbox existed or before its purge.
  const inboundNote = line.inbound_only && !chat?.health?.last_inbound_at ? (chat ? REASONS.inboundOnlyNote : REASONS.inboundOnlyNewNote) : null;
  return allow(
    inboundNote,
    noSms && REASONS.noSmsNote,
    line.cancel_at && `Queued and held messages fail when the line ends ${date(line.cancel_at)}.`,
  );
}

export function canStartConversation(ctx: GateContext): Gate {
  if (ctx.line.protection?.state === 'paused') return deny(REASONS.paused);
  return canSend({ ...ctx, chat: null });
}

function reactionBase(ctx: GateContext, m: MessageView): Gate | null {
  const { line, chat } = ctx;
  if (line.ended || line.status !== 'active') return deny(REASONS.inactive);
  if (chat?.is_group) return deny(REASONS.group);
  if (m.system || m.kind === 'reaction') return deny(REASONS.notImessage);
  if (m.origin === 'device') return deny(REASONS.deviceTyped);
  // parent_not_yet_acked is temporary on API-sent messages: re-enabled once sent.
  if (m.direction === 'outbound' && !['sent', 'delivered', 'read'].includes(m.status)) return deny(REASONS.waitSent);
  if (m.service !== 'iMessage') return deny(REASONS.notImessage);
  if (m.attachments.length > 1) return deny(REASONS.manyFiles);
  if (normalizeHandle(handleOf(ctx)).length > 20) return deny(REASONS.longHandle);
  for (const code of PERMANENT_422.reaction) if (ctx.refused?.has(code)) return deny(REASONS.notImessage);
  return null;
}

export function canReact(ctx: GateContext, m: MessageView): Gate {
  const base = reactionBase(ctx, m);
  if (base) return base;
  if (!capActive(ctx.line, 'reactions_out')) return deny(REASONS.reactionsOff);
  return allow();
}

export function canRemoveReaction(ctx: GateContext, m: MessageView): Gate {
  const base = reactionBase(ctx, m);
  if (base) return base;
  if (!capActive(ctx.line, 'reactions_out')) return deny(REASONS.reactionsOff);
  if (!capActive(ctx.line, 'reaction_remove_out')) return deny(REASONS.removeOff);
  return allow();
}

/** Threaded reply: the parent is on the same line (always, inside a chat). */
export function canReply(ctx: GateContext): Gate {
  const send = canSend(ctx);
  if (!send.allowed) return send;
  return allow(ctx.line.byod && !capActive(ctx.line, 'reactions_out') && REASONS.replyPlain);
}

export function canType(ctx: GateContext): Gate {
  const { line, chat } = ctx;
  if (!isImessageLine(line)) return deny(REASONS.typingAndroid);
  if (line.shared) return deny(REASONS.typingShared); // iSnap drops it silently there
  if (chat?.is_group) return deny(REASONS.group);
  if (!isE164(normalizeHandle(handleOf(ctx)))) return deny(REASONS.typingHandle);
  if (!capActive(line, 'typing_out')) return deny(REASONS.typingOff);
  for (const code of PERMANENT_422.typing) if (ctx.refused?.has(code)) return deny(REASONS.typingHandle);
  return allow();
}

/**
 * Read receipts. On shared lines and on BYOD lines without mark_read_out,
 * nothing reaches the contact but read_at is still set: "Marks read here only".
 */
export function canMarkRead(ctx: GateContext): Gate {
  const { line } = ctx;
  if (!isImessageLine(line)) return deny(REASONS.receiptsAndroid);
  if (!isE164(normalizeHandle(handleOf(ctx)))) return deny(REASONS.receiptsHandle);
  for (const code of PERMANENT_422.markRead) if (ctx.refused?.has(code)) return deny(REASONS.receiptsHandle);
  return allow((line.shared || (line.byod && !capActive(line, 'mark_read_out'))) && REASONS.hereOnly);
}

export function canUseEffect(ctx: GateContext, draft: { body: string; hasAttachment: boolean }): Gate {
  const { line } = ctx;
  if (!isImessageLine(line)) return deny(REASONS.effectsAndroid);
  if (line.shared) return deny(REASONS.effectsShared); // message.effect is always null there
  if (!draft.body.trim() || draft.hasAttachment) return deny(REASONS.effectsBody);
  if (!capActive(line, 'effects')) return deny(REASONS.effectsOff);
  return allow();
}

export function canRecordVoice(ctx: GateContext): Gate {
  const { line } = ctx;
  if (line.billing_tier === 'rental_iphone') return allow();
  if (line.byod && isImessageLine(line) && capActive(line, 'reactions_out')) return allow();
  return deny(REASONS.voice);
}

export function canAttach(ctx: GateContext): Gate {
  if (ctx.trialKey) return deny(REASONS.attachTrial);
  if (ctx.line.byod && ctx.line.runtime_capabilities?.send_attachment === 'disabled') return deny(REASONS.attachOff);
  return allow();
}

export function canShareContactCard(ctx: GateContext): Gate {
  const send = canSend(ctx);
  if (!send.allowed) return send;
  if (ctx.trialKey) return deny(REASONS.attachTrial);
  if (!isE164(normalizeHandle(handleOf(ctx)))) return deny(REASONS.cardHandle);
  return allow();
}

/** Lookup through the line's own device only when its probe works; otherwise without from_line_id. */
export function lookupFromLine(line: LineView): boolean {
  return !line.byod || capActive(line, 'lookup_probe');
}
