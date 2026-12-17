import type { MessageView } from '@/lib/view';
import { clock, clockIn, when } from './time';

/**
 * Held messages (status `scheduled`), spec C7. One file so the wording can be
 * reviewed in one place. The meanings come from the docs ("Held messages" in
 * the sending-limits guide) and from the OpenAPI definition of
 * MessageV1.schedule_reason. D: in the docs; N: in the 2.4.0 types; M: newer.
 */
export const HOLD_SENTENCES: Record<string, string> = {
  minute_limit_exceeded: 'Held: the line reached its per-minute limit.', // D
  hourly_limit_exceeded: 'Held: the line reached its hourly limit.', // D
  total_message_quota_exceeded: 'Held: the line reached its 24-hour message limit.', // D
  new_contact_quota_exceeded: 'Held: the line reached its 24-hour limit for new contacts.', // D
  known_contact_quota_exceeded: 'Held: the line reached its 24-hour limit for known contacts.', // D
  inter_message_delay: 'Waiting: the line spaces out its messages.', // D
  inter_new_contact_delay: 'Waiting: the line spaces out messages to new contacts.', // D
  quiet_hours: "Held for quiet hours in the recipient's time.", // D
  carrier_retry: "Waiting for the line's device to take it.", // D
  pending_retry: 'Waiting: iSnap is retrying the release of this message.', // D
  daily_cold_contact_limit: 'Held: the line reached its daily limit for cold contacts.', // N
  reply_lane_exhausted: "Held: today's reply allowance is used.", // M
  unengaged_spacing: 'Spaced out: messages to contacts who have not replied leave further apart.', // M
  unengaged_budget: "Held: the line's allowance for contacts who have not replied is used.", // M
  followup_backoff: 'Follow-up spaced out.', // M
  engagement_brake: 'Held: too few of the contacts this line wrote to replied, so new first messages wait.', // M
  campaign_spread: 'Spread out: a send to many recipients leaves over time.', // M
  line_protect: 'Held while iSnap protects this line.', // M
  line_down: 'Held: the line is down.', // M
};

/** An unknown reason is treated as a hold (spec §4.10). */
export const GENERIC_HOLD = 'Held. It leaves when the line has room.';
export const WAITS_FOR_REPLY = 'Waits for the contact to reply.';
export const BEHIND_EARLIER = 'Waiting behind an earlier message to this contact.';
export const LONG_HOLD = 'May fail before it leaves (holds end after 48 hours). Cancel and send later.';
export const FILE_EXPIRES_FIRST = 'The file may expire before this leaves. It would go without the file.';

export function holdSentence(reason: string | null | undefined): string {
  return (reason && HOLD_SENTENCES[reason]) || GENERIC_HOLD;
}

export interface HoldNote {
  sentence: string;
  /** O9 [M]: reason_detail and message.held, when the API sends them. */
  detail: string | null;
  /** "Leaves 9:00 AM their time (Thu 6:00 PM yours)", or "Waits for the contact to reply." */
  leaves: string;
  warnings: string[];
}

/**
 * Everything shown under a held bubble. `earlierPending`: an earlier outbound
 * message to the same contact is not final (a held message takes its
 * predecessor's reason). `timezone`: the recipient's zone when known (line
 * queue item).
 */
export function holdNote(m: MessageView, opts: { earlierPending?: boolean; timezone?: string | null; viewerZone?: string; now?: Date } = {}): HoldNote {
  const warnings: string[] = [];
  let leaves = WAITS_FOR_REPLY;
  if (m.scheduled_for) {
    // Quiet hours are counted in the recipient's time: show it first when the zones differ.
    const viewerZone = opts.viewerZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const theirs = opts.timezone && opts.timezone !== viewerZone ? clockIn(m.scheduled_for, opts.timezone) : null;
    leaves = theirs ? `Leaves ${theirs} their time (${when(m.scheduled_for, opts.now)} yours)` : `Leaves ${when(m.scheduled_for, opts.now)}`;
    // A 202 whose hold ends more than 48 h later describes a message that can fail before it leaves.
    if (Date.parse(m.scheduled_for) - Date.parse(m.created_at) > 48 * 3600_000) warnings.push(LONG_HOLD);
    // A file that expires before the message leaves is left out.
    if (m.attachments.some((a) => a.expires_at && a.expires_at < m.scheduled_for!)) warnings.push(FILE_EXPIRES_FIRST);
  }
  if (opts.earlierPending) warnings.push(BEHIND_EARLIER);
  return { sentence: holdSentence(m.schedule_reason), detail: holdDetail(m), leaves, warnings };
}

/**
 * O9 [M] hold details: Budget {used, limit, resets_at}, Spacing {next_at},
 * Brake {replied, of}, Spread {recipients, spread_until}. Unknown keys are
 * ignored; `message.held` (sent once after a 60 s hold) adds "Held for a while".
 */
export function holdDetail(m: MessageView): string | null {
  const d = m.reason_detail;
  const parts: string[] = [];
  if (d?.used !== undefined && d.limit !== undefined) parts.push(`${d.used} of ${d.limit} used${d.resets_at ? `, room at ${clock(d.resets_at)}` : ''}`);
  else if (d?.replied !== undefined && d.of !== undefined) parts.push(`${d.replied} of ${d.of} replied`);
  else if (d?.recipients !== undefined) parts.push(`${d.recipients} recipients${d.spread_until ? `, spread until ${when(d.spread_until)}` : ''}`);
  else if (d?.next_at) parts.push(`Next slot ${when(d.next_at)}`);
  if (m.held_at) parts.push('Held for a while');
  return parts.length ? parts.join(' · ') : null;
}
