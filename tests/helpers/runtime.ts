import { openDatabase } from '@/lib/store/db';
import { Store } from '@/lib/store/queries';
import { Bus } from '@/lib/events/bus';
import type { IngestDeps } from '@/lib/events/ingest';
import type { RemoteChat, RemoteLine, RemoteMessage } from '@/lib/backend/types';

/** An in-memory store with fake network dependencies for ingest tests. */
export function testDeps(overrides: Partial<IngestDeps> = {}) {
  const store = new Store(openDatabase(null));
  const bus = new Bus();
  const calls = { refreshLines: 0, getChat: [] as string[], getMessage: [] as string[] };
  const deps: IngestDeps = {
    store,
    bus,
    getChat: async (id) => {
      calls.getChat.push(id);
      return null;
    },
    getMessage: async (id) => {
      calls.getMessage.push(id);
      return null;
    },
    refreshLines: async () => {
      calls.refreshLines += 1;
    },
    refreshAttention: () => undefined,
    ...overrides,
  };
  return { store, bus, deps, calls };
}

export const LINE = 'line_TestLine00000000000000001';
export const LINE2 = 'line_TestLine00000000000000002';
export const CHAT = 'chat_TestChat00000000000000001';
export const GROUP = 'chat_TestGroup0000000000000001';

export function line(id = LINE, extra: Partial<RemoteLine> = {}): RemoteLine {
  return {
    id,
    phone_number: '+12025550100',
    billing_tier: 'rental_iphone',
    byod: false,
    shared: false,
    test_line: false,
    inbound_only: false,
    capabilities: ['imessage', 'sms'],
    status: 'active',
    metadata: null,
    created_at: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

export function chat(extra: Partial<RemoteChat> = {}): RemoteChat {
  return {
    id: CHAT,
    line_id: LINE,
    contact_handle: '+12025550110',
    is_group: false,
    member_count: null,
    outbound_number: null,
    last_message_at: '2026-12-01T10:00:00Z',
    health: null,
    ...extra,
  };
}

let n = 0;
export function message(extra: Partial<RemoteMessage> = {}): RemoteMessage {
  n += 1;
  return {
    id: `msg_TestMessage${String(n).padStart(14, '0')}`,
    line_id: LINE,
    direction: 'outbound',
    kind: 'message',
    to: '+12025550110',
    from: '+12025550100',
    body: 'Hello',
    service: null,
    status: 'queued',
    reply_to_message_id: null,
    metadata: null,
    attachments: [],
    reactions: [],
    scheduled_for: null,
    schedule_reason: null,
    created_at: '2026-12-01T10:00:00Z',
    queued_at: '2026-12-01T10:00:00Z',
    sent_at: null,
    delivered_at: null,
    read_at: null,
    failed_at: null,
    cancelled_at: null,
    error_code: null,
    error_message: null,
    ...extra,
  };
}

let e = 0;
/** A six-field envelope, as iSnap delivers it. */
export function envelope(eventType: string, data: Record<string, unknown>, id?: string) {
  e += 1;
  return {
    event_id: id ?? `evt_TestEvent${String(e).padStart(16, '0')}`,
    event_type: eventType,
    api_version: 'v1',
    created_at: '2026-12-01T10:00:05Z',
    trace_id: '0123456789abcdef0123456789abcdef',
    data: { metadata: null, line_metadata: null, ...data },
  };
}

export const raw = (env: object) => JSON.stringify(env);
