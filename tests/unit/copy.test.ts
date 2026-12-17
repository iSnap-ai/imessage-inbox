import { describe, expect, it } from 'vitest';
import { GENERIC_HOLD, HOLD_SENTENCES, holdDetail, holdNote, holdSentence, LONG_HOLD, FILE_EXPIRES_FIRST, WAITS_FOR_REPLY, BEHIND_EARLIER } from '@/lib/copy/holds';
import { failureCopy } from '@/lib/copy/failures';
import { NO_ANSWER, refusalSentence, retryAt, sendRecovery, type ApiError } from '@/lib/copy/errors';
import { fallbackNote, queueNote, receiptText, composerPlaceholder } from '@/lib/copy/receipts';
import { quietHoursText } from '@/lib/copy/time';
import { messageFromRemote } from '@/lib/events/map';
import { message } from '../helpers/runtime';
import type { QuotaView } from '@/lib/view';

const KNOWN_REASONS = [
  'minute_limit_exceeded', 'hourly_limit_exceeded', 'total_message_quota_exceeded', 'new_contact_quota_exceeded', 'known_contact_quota_exceeded',
  'inter_message_delay', 'inter_new_contact_delay', 'quiet_hours', 'carrier_retry', 'pending_retry', 'daily_cold_contact_limit',
  'reply_lane_exhausted', 'unengaged_spacing', 'unengaged_budget', 'followup_backoff', 'engagement_brake', 'campaign_spread', 'line_protect', 'line_down',
];

describe('hold copy (C7)', () => {
  it('has a sentence for every known schedule_reason (D, N and M)', () => {
    for (const r of KNOWN_REASONS) expect(HOLD_SENTENCES[r], r).toBeTruthy();
    expect(Object.keys(HOLD_SENTENCES).sort()).toEqual([...KNOWN_REASONS].sort());
  });
  it('treats an unknown reason as a generic hold', () => {
    expect(holdSentence('brand_new_reason')).toBe(GENERIC_HOLD);
    expect(holdSentence(null)).toBe(GENERIC_HOLD);
  });
  it('shows "Waits for the contact to reply." for any reason when scheduled_for is null, and skips the 48-hour check', () => {
    for (const reason of ['followup_backoff', 'engagement_brake', 'quiet_hours']) {
      const m = messageFromRemote(message({ status: 'scheduled', schedule_reason: reason, scheduled_for: null, created_at: '2026-01-01T00:00:00Z' }));
      const note = holdNote(m);
      expect(note.leaves).toBe(WAITS_FOR_REPLY);
      expect(note.warnings).not.toContain(LONG_HOLD);
    }
  });
  it('warns about holds longer than 48 hours, files that expire first, and earlier messages', () => {
    const m = messageFromRemote(
      message({
        status: 'scheduled',
        schedule_reason: 'quiet_hours',
        created_at: '2026-12-01T00:00:00Z',
        scheduled_for: '2026-12-03T06:00:00Z',
        attachments: [{ id: 'att_1', content_type: 'image/png', filename: 'a.png', size_bytes: 1, duration_ms: null, expires_at: '2026-12-02T00:00:00Z' }],
      }),
    );
    const note = holdNote(m, { earlierPending: true, timezone: 'America/Los_Angeles', viewerZone: 'Europe/Paris' });
    expect(note.warnings).toEqual([LONG_HOLD, FILE_EXPIRES_FIRST, BEHIND_EARLIER]);
    expect(note.leaves).toMatch(/^Leaves 10:00 PM their time \(.* yours\)$/);
    expect(holdNote(m, { timezone: 'Europe/Paris', viewerZone: 'Europe/Paris' }).leaves).not.toContain('their time');
  });
});

describe('hold details (O9, [M])', () => {
  it('reads reason_detail shapes and message.held, ignoring unknown keys', () => {
    const base = messageFromRemote(message({ status: 'scheduled', schedule_reason: 'unengaged_budget' }));
    expect(holdDetail({ ...base, reason_detail: { used: 50, limit: 50, resets_at: null } })).toBe('50 of 50 used');
    expect(holdDetail({ ...base, reason_detail: { replied: 2, of: 40 } })).toBe('2 of 40 replied');
    expect(holdDetail({ ...base, reason_detail: { recipients: 300 } })).toBe('300 recipients');
    expect(holdDetail({ ...base, reason_detail: null, held_at: '2026-12-01T10:01:00Z' })).toBe('Held for a while');
    expect(holdDetail(base)).toBeNull();
  });
});

describe('quiet hours (I10)', () => {
  const curve = (quiet: number[]) => Array.from({ length: 24 }, (_, hour) => ({ hour, weight: quiet.includes(hour) ? 0 : 1 }));
  it('reads a range that crosses midnight as one range', () => {
    expect(quietHoursText(curve([22, 23, 0, 1, 2, 3, 4, 5, 6]))).toBe('22:00 to 7:00 (9 hours with no sending)');
  });
  it('reads ranges inside a day, several ranges, none and all', () => {
    expect(quietHoursText(curve([1, 2, 3]))).toBe('1:00 to 4:00 (3 hours with no sending)');
    expect(quietHoursText(curve([0, 1, 12, 13]))).toBe('0:00 to 2:00, 12:00 to 14:00 (4 hours with no sending)');
    expect(quietHoursText(curve([]))).toBe('None');
    expect(quietHoursText(curve(Array.from({ length: 24 }, (_, h) => h)))).toBe('All day');
  });
});

describe('failure copy (C8)', () => {
  it('maps every error_code, by code only', () => {
    expect(failureCopy(null).sentence).toBe("The line's device reported it did not go.");
    expect(failureCopy('carrier_unavailable')).toMatchObject({ sendAgain: 'yes', lineLink: true });
    expect(failureCopy('no_terminal_ack').sendAgain).toBe('ask');
    expect(failureCopy('carrier_terminated').sendAgain).toBe('no');
    expect(failureCopy('line_offline_stale').sendAgain).toBe('yes');
    expect(failureCopy('line_protect').sentence).toContain('protected');
    expect(failureCopy('line_down').sentence).toContain('down');
    expect(failureCopy('something_new')).toMatchObject({ sentence: 'Not sent.', sendAgain: 'yes' });
  });
});

const err = (status: number, code: string, extra: Partial<ApiError> = {}): ApiError => ({ status, code, kind: 'api', trace_id: 't', request_id: 'r', retry_after: null, issues: [], ...extra });

describe('refusal copy (§4.12)', () => {
  const codes: [string, number, RegExp][] = [
    ['validation_failed', 400, /not valid/],
    ['bad_request', 400, /phone number/],
    ['line_not_active', 403, /not active/],
    ['line_suspended', 403, /suspended/],
    ['forbidden', 403, /API key cannot/],
    ['outbound_first_forbidden', 403, /wrote to it first/],
    ['not_found', 404, /no longer exists/],
    ['idempotency_conflict', 409, /Check the thread/],
    ['reply_to_cross_line', 422, /this line/],
    ['minute_limit_exceeded', 429, /per-minute limit. Try again at/],
    ['hourly_limit_exceeded', 429, /hourly limit. Try again at/],
    ['total_message_quota_exceeded', 429, /24-hour limit \(messages\)/],
    ['new_contact_quota_exceeded', 429, /24-hour limit \(new contacts\)/],
    ['known_contact_quota_exceeded', 429, /24-hour limit \(known contacts\)/],
    ['queue_full', 429, /queue is full/],
    ['pool_exhausted', 429, /pool has room/],
    ['rate_limit_exceeded', 429, /Too many requests/],
    ['lookup_rate_limit_exceeded', 429, /Lookup limit/],
    ['line_pool_exhausted', 503, /shared line is busy/],
    ['quota_state_unavailable', 503, /shared line is busy/],
    ['internal_error', 500, /iSnap had a problem/],
    ['trial_needs_inbound', 402, /must reply first/],
    ['trial_scope_violation', 403, /paired phone/],
    ['trial_attachments_unsupported', 403, /only send text/],
  ];
  it.each(codes)('%s → its sentence', (code, status, re) => {
    expect(refusalSentence(err(status, code, { retry_after: 60 }))).toMatch(re);
  });
  it('decides unknown codes by status, never by message', () => {
    expect(refusalSentence(err(429, 'new_429_code', { retry_after: 30 }))).toMatch(/Too many requests/);
    expect(refusalSentence(err(503, 'new_5xx'))).toMatch(/iSnap had a problem/);
    expect(refusalSentence(err(422, 'new_4xx'))).toBe('iSnap refused this.');
    expect(refusalSentence({ ...err(0, 'connection_error'), kind: 'connection' })).toBe(NO_ANSWER);
  });
  it('takes the 24-hour quota time from *_frees_at, not retryAfter', () => {
    const quota = { messages: { frees_at: '2026-12-01T15:12:00Z' } } as unknown as QuotaView;
    const e = err(429, 'total_message_quota_exceeded', { retry_after: 30_000 });
    expect(retryAt(e, quota)).toEqual({ at: Date.parse('2026-12-01T15:12:00Z'), auto: false });
    expect(retryAt(err(429, 'rate_limit_exceeded', { retry_after: 60 }), null, 0)).toEqual({ at: 60_000, auto: true });
    expect(retryAt(err(429, 'hourly_limit_exceeded', { retry_after: 3600 }), null, 0)).toEqual({ at: 3_600_000, auto: false });
  });
  it('a 429 or no answer keeps the key (Try again); other 4xx offer Edit and Discard', () => {
    expect(sendRecovery(err(429, 'minute_limit_exceeded'))).toBe('retry_same_key');
    expect(sendRecovery({ ...err(0, 'timeout'), kind: 'connection' })).toBe('retry_same_key');
    expect(sendRecovery(err(503, 'service_unavailable'))).toBe('retry_same_key');
    expect(sendRecovery(err(403, 'outbound_first_forbidden'))).toBe('edit_discard');
    expect(sendRecovery(err(400, 'bad_request'))).toBe('edit_discard');
  });
});

describe('receipts and service notes (C6)', () => {
  const m = (extra: Parameters<typeof message>[0]) => messageFromRemote(message(extra));
  it('SMS and RCS never show Delivered or Read', () => {
    expect(receiptText(m({ status: 'delivered', service: 'SMS' }))).toBe('Sent');
    expect(receiptText(m({ status: 'read', service: 'RCS', read_at: '2026-12-01T10:00:00Z' }))).toBe('Sent');
    expect(receiptText(m({ status: 'delivered', service: 'iMessage' }))).toBe('Delivered');
    expect(receiptText(m({ status: 'read', service: 'iMessage', read_at: '2026-12-01T16:41:00Z' }))).toMatch(/^Read /);
  });
  it('fallback notes: Went as after sent, Tried as after failed, nothing before', () => {
    const base = m({ status: 'queued' });
    expect(fallbackNote({ ...base, fallback: { service: 'SMS', at: null } })).toBeNull();
    expect(fallbackNote({ ...base, status: 'sent', fallback: { service: 'SMS', at: null } })).toBe('Went as SMS');
    expect(fallbackNote({ ...base, status: 'failed', fallback: { service: 'RCS', at: null } })).toBe('Tried as RCS');
    expect(fallbackNote({ ...base, status: 'delivered', fallback: { service: 'iMessage', at: null } })).toBe('Went as iMessage');
  });
  it('queue note and composer placeholder', () => {
    expect(queueNote({ queue_position: 0, is_new_contact: false })).toBe('Leaves now');
    expect(queueNote({ queue_position: 3, is_new_contact: true })).toBe('#3 in line');
    expect(composerPlaceholder('SMS')).toBe('Text Message');
    expect(composerPlaceholder(null)).toBe('Message');
  });
});
