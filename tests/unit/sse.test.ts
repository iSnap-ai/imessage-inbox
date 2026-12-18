import { describe, expect, it } from 'vitest';
import { SseParser } from '@/lib/backend/isnap/sse';

describe('SSE parser', () => {
  it('parses LF frames with id, event and data', () => {
    const p = new SseParser();
    expect(p.push('id: evt_1\nevent: message.sent\ndata: {"a":1}\n\n')).toEqual([{ id: 'evt_1', event: 'message.sent', data: '{"a":1}' }]);
  });

  it('handles CRLF and a CR split across chunks', () => {
    const p = new SseParser();
    const frames = [...p.push('event: heartbeat\r'), ...p.push('\ndata: {"ts":1}\r'), ...p.push('\n\r'), ...p.push('\n')];
    expect(frames).toEqual([{ id: null, event: 'heartbeat', data: '{"ts":1}' }]);
  });

  it('an empty chunk between the CR and the LF of a CRLF changes nothing', () => {
    const p = new SseParser();
    expect([...p.push('data: a\r'), ...p.push(''), ...p.push('\ndata: b\n\n')].map((f) => f.data)).toEqual(['a\nb']);
  });

  it('accepts bare CR line ends', () => {
    expect(new SseParser().push('data: x\r\r')).toEqual([{ id: null, event: 'message', data: 'x' }]);
  });

  it('ignores comments and joins multi-line data', () => {
    const p = new SseParser();
    expect(p.push(': keep-alive\ndata: line one\ndata: line two\n\n')).toEqual([{ id: null, event: 'message', data: 'line one\nline two' }]);
  });

  it('waits for the blank line across chunks', () => {
    const p = new SseParser();
    expect(p.push('data: {"par')).toEqual([]);
    expect(p.push('tial":true}\n')).toEqual([]);
    expect(p.push('\n')).toEqual([{ id: null, event: 'message', data: '{"partial":true}' }]);
  });
});
