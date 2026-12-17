import { afterEach, describe, expect, it } from 'vitest';
import { log, setLogSink } from '@/lib/log';
import { ingestRaw } from '@/lib/events/ingest';
import { send } from '@/lib/inbox';
import { getRuntime } from '@/lib/runtime';
import { CHAT, chat, envelope, line, message, raw, testDeps } from '../helpers/runtime';

const SECRETS = ['A private sentence', 'Avery Example', '+12025550110', '(202) 555-0110', 'private-scan.pdf', 'upload-secret', 'inbox_send_id'];

let restore: (() => void) | null = null;
afterEach(() => restore?.());

function capture(): string[] {
  const lines: string[] = [];
  restore = setLogSink((l) => lines.push(l));
  return lines;
}

describe('logs hold ids only (§8)', () => {
  it('drops every field outside the allowlist', () => {
    const lines = capture();
    log.info('test', { event_id: 'evt_1', body: 'A private sentence', handle: '+12025550110', url: 'https://example.com/upload-secret' });
    expect(lines).toEqual([JSON.stringify({ level: 'info', msg: 'test', event_id: 'evt_1' })]);
  });

  it('ingest logs no body, handle, name, file name or metadata', async () => {
    const lines = capture();
    const { store, deps } = testDeps({ getChat: async () => chat() });
    store.saveLineList([line()]);
    const m = message({
      direction: 'inbound',
      from: '+12025550110',
      status: 'delivered',
      body: 'A private sentence',
      metadata: { inbox_send_id: 'k' },
      attachments: [{ id: 'att_1', content_type: 'application/pdf', filename: 'private-scan.pdf', size_bytes: 10, duration_ms: null }],
    });
    await ingestRaw(raw(envelope('message.received', { message: m, chat_id: CHAT, contact_name: 'Avery Example' })), deps);
    await ingestRaw('{"not":"an event","body":"A private sentence"}', deps);
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) for (const s of SECRETS) expect(l).not.toContain(s);
  });

  it('a send logs nothing personal, accepted or refused', async () => {
    const lines = capture();
    const rt = getRuntime();
    await rt.lines.refresh(true);
    const lineId = rt.store.lineViews().find((l) => l.phone_number === '+12025550100')!.id;
    await send(rt, { key: 'log-test-key-1', line_id: lineId, to: '+12025550110', body: 'A private sentence' });
    await send(rt, { key: 'log-test-key-2', line_id: lineId, to: '+14155550000', body: 'A private sentence' }).catch(() => undefined);
    for (const l of lines) for (const s of SECRETS) expect(l).not.toContain(s);
  });
});
