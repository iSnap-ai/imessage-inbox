import { describe, expect, it } from 'vitest';
import { IsnapBackend } from '@/lib/backend/isnap/backend';
import { ingestRaw } from '@/lib/events/ingest';
import { applyRemoteMessage } from '@/lib/events/reducer';
import type { RemoteChat, RemoteLine } from '@/lib/backend/types';
import { fakeIsnap, ok } from '../../kit/conformance/fake-isnap/index';
import { CHAT, chat, envelope, line, LINE, message, raw, testDeps } from '../helpers/runtime';

/**
 * P-62: every *_at value is stored and served in UTC with milliseconds,
 * whatever valid form iSnap sent: they are compared as text.
 */
const FORM = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** 10:00:0<s> UTC, in one of three other forms. */
const other = (s: number, form: number) => [`2026-12-01T10:00:0${s}Z`, `2026-12-01T12:00:0${s}+02:00`, `2026-12-01T10:00:0${s}.000000Z`][form % 3]!;
const utc = (s: number) => `2026-12-01T10:00:0${s}.000Z`;

/** The values of every time field, with their paths; `metadata` is the customer's and is left out. */
function times(v: unknown, path = ''): [string, string][] {
  if (Array.isArray(v)) return v.flatMap((x, i) => times(x, `${path}[${i}]`));
  if (!v || typeof v !== 'object') return [];
  return Object.entries(v).flatMap(([k, x]): [string, string][] =>
    k === 'metadata' ? [] : typeof x === 'string' && (k.endsWith('_at') || ['at', 'since', 'hour', 'scheduled_for', 'spread_until', 'next_slot'].includes(k)) ? [[`${path}.${k}`, x]] : times(x, `${path}.${k}`),
  );
}
const wrong = (v: unknown) => times(v).filter(([, t]) => !FORM.test(t));

describe('events', () => {
  it('a message and its chat, reactions and holds', async () => {
    const { store, deps } = testDeps({ getChat: async () => chat({ last_message_at: other(1, 1), health: { status: 'healthy', reason: null, unanswered_outbound: 0, last_inbound_at: other(1, 0), last_outbound_at: other(0, 2) } }) });
    store.saveLineList([line()]);
    const m = message({
      direction: 'inbound', from: '+12025550110', to: '+12025550100', status: 'delivered', created_at: other(2, 1), queued_at: null, delivered_at: other(3, 0),
      attachments: [{ id: 'att_1', content_type: 'image/png', filename: 'a.png', size_bytes: 1, duration_ms: null, expires_at: other(4, 1) } as never],
      reactions: [{ reaction_type: 'like', reaction_emoji: null, from_handle: '+12025550110', direction: 'inbound', created_at: other(5, 2) }],
    });
    await ingestRaw(raw({ ...envelope('message.received', { message: m, chat_id: CHAT, contact_name: 'Avery Example', received_at: other(6, 1) }), created_at: other(7, 1) }), deps);
    expect(store.chatView(CHAT)).toMatchObject({ last_message_at: utc(6), health: { last_inbound_at: utc(1), last_outbound_at: utc(0) } });
    expect(store.messageView(m.id)).toMatchObject({ created_at: utc(2), delivered_at: utc(3), attachments: [{ expires_at: utc(4) }], reactions: [{ at: utc(5) }] });
    expect(store.db.prepare('SELECT received_at FROM events_seen').get()).toEqual({ received_at: utc(7) });

    const ours = message({ status: 'scheduled', created_at: other(1, 1), queued_at: other(1, 0), scheduled_for: other(9, 1), schedule_reason: 'quiet_hours', reason_detail: { next_at: other(9, 1) }, queue_info: { queue_position: 1, is_new_contact: false, next_slot_available_at: other(8, 1) } });
    await ingestRaw(raw(envelope('message.held', { message: ours, held_at: other(4, 1) })), deps);
    await ingestRaw(raw(envelope('message.fallback_triggered', { message: ours, fallback_service: 'SMS', triggered_at: other(5, 1) })), deps);
    await ingestRaw(raw(envelope('reaction.received', { parent_message_id: ours.id, reaction_id: 'rxn_1', reaction_type: 'love', line_id: LINE, direction: 'inbound', from_handle: '+12025550110', received_at: other(6, 1) })), deps);
    await ingestRaw(raw(envelope('binding.released', { line_id: LINE, contact_handle: '+12025550110', released_at: other(7, 1) })), deps);
    await ingestRaw(raw({ ...envelope('line.offline', { line_id: LINE }), created_at: other(8, 1) }), deps);
    expect(store.messageView(ours.id)).toMatchObject({ scheduled_for: utc(9), held_at: utc(4), fallback: { at: utc(5) }, reason_detail: { next_at: utc(9) }, reactions: [{ at: utc(6) }], queue_info: { next_slot_available_at: utc(8) } });
    expect(store.chatView(CHAT)?.binding_released_at).toBe(utc(7));
    expect(store.db.prepare('SELECT last_event_at FROM lines').get()).toEqual({ last_event_at: utc(8) });
  });

  it('owned_since is compared as a time', async () => {
    const { store, deps } = testDeps();
    store.saveLineList([line()]);
    store.setOwnedSince(LINE, utc(5));
    const at = (created_at: string) => ingestRaw(raw(envelope('message.delivered', { message: message({ status: 'delivered', created_at }) })), deps);
    expect(await at(other(4, 1))).toBe('dropped'); // 12:00:04+02:00 is before 10:00:05Z
    expect(await at(other(6, 0))).toBe('applied');
  });

  it('a message read from the API', () => {
    const { store } = testDeps();
    store.saveLineList([line()]);
    const m = message({ status: 'sent', created_at: other(1, 1), queued_at: other(1, 0), sent_at: other(2, 1) });
    applyRemoteMessage(store, m);
    expect(store.messageView(m.id)).toMatchObject({ created_at: utc(1), queued_at: utc(1), sent_at: utc(2) });
  });

  it('text that is not a date stays as it was sent', async () => {
    const { store, deps } = testDeps();
    store.saveLineList([line()]);
    const m = message({ created_at: 'soon' });
    await ingestRaw(raw(envelope('message.queued', { message: m })), deps);
    expect(store.messageView(m.id)?.created_at).toBe('soon');
  });
});

describe('the views of the live backend', () => {
  const t = other(3, 1);
  const answers: Record<string, unknown> = {
    '/v1/lines/my': { lines: [{ ...line(), cancel_at: t, created_at: t, pending_variant: { inbound_only: true, effective_at: t }, metadata: { crm_synced_at: t } }] },
    '/v1/lines/line_1/health': { byod: true, state: 'active', last_heartbeat_at: t, last_offline_at: t },
    '/v1/lines/line_1/quota': { line_id: 'line_1', daily_new_frees_at: t, daily_known_frees_at: t, daily_total_frees_at: t, hourly_frees_at: t, minute_frees_at: t, daily_reply_frees_at: t },
    '/v1/lines/line_1/queue': { summary: { next_scheduled_at: t, last_scheduled_at: t }, items: [{ id: 'msg_1', status: 'scheduled', scheduled_for: t, created_at: t }], has_more: false, next_cursor: null },
    '/v1/lines/line_1/health-score': { items: [{ hour: t, score: 1, band: 'low' }] },
    '/v1/attention': { entries: [{ line_id: 'line_1', since: t, reasons: [] }] },
    '/v1/chats/chat_1/participants': { items: [{ handle: '+12025550110', joined_at: t }] },
    '/v1/attachments/att_1': { id: 'att_1', expires_at: t, uploaded_at: t, warnings: [] },
    '/v1/webhooks': { webhooks: [{ id: 'wh_1', events: ['*'], last_success_at: t, last_failure_at: t }] },
    '/v1/webhooks/wh_1/deliveries': { items: [{ id: 'whd_1', created_at: t, next_retry_at: t }], has_more: false, next_cursor: null },
  };
  const { fetch } = fakeIsnap([(r) => (r.path in answers ? ok(answers[r.path]) : undefined)]);
  const b = new IsnapBackend({ apiKey: 'isnap_test_' + '0'.repeat(64), baseUrl: 'http://127.0.0.1:9', events: 'stream', feedPollSeconds: 300, lineIds: [] }, { fetch });
  it.each<[string, () => Promise<unknown>, number]>([
    ['lineHealth', () => b.lineHealth('line_1'), 2],
    ['lineQuota', () => b.lineQuota('line_1'), 6],
    ['lineQueue', () => b.lineQueue('line_1', {}), 4],
    ['lineScoreHistory', () => b.lineScoreHistory('line_1'), 1],
    ['attention', () => b.attention(), 1],
    ['participants', () => b.participants('chat_1'), 1],
    ['getAttachment', () => b.getAttachment('att_1'), 2],
    ['webhooks.list', () => b.webhooks.list(), 2],
    ['webhooks.deliveries', () => b.webhooks.deliveries('wh_1'), 2],
    ['listLines', () => b.listLines(), 3],
  ])('%s', async (_name, read, count) => {
    const view = await read();
    expect(times(view)).toHaveLength(count);
    expect(wrong(view)).toEqual([]);
  });

  it("the lines keep the customer's metadata as it is", async () => {
    expect((await b.listLines())[0]!.metadata).toEqual({ crm_synced_at: t });
  });

  it('a chat and a line saved to the store', () => {
    const { store } = testDeps();
    store.saveLineList([line(LINE, { cancel_at: t } as Partial<RemoteLine>)]);
    store.upsertChat(chat({ last_message_at: t } as Partial<RemoteChat>));
    expect(store.chatView(CHAT)?.last_message_at).toBe(utc(3));
  });
});
