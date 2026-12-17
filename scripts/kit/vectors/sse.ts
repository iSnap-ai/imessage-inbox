/**
 * kit/vectors/sse-parser.json: the iSnap event stream as the reference reads
 * it: bytes through a streaming UTF-8 decoder (TextDecoder: a leading BOM is
 * dropped, invalid bytes become U+FFFD), then lib/backend/isnap/sse.ts.
 */
import { SseParser } from '@/lib/backend/isnap/sse';

export interface SseCase {
  name: string;
  /** The body as received, one entry per network chunk, base64 of the bytes. */
  chunks_base64: string[];
  /** The same chunks as text where they are valid UTF-8 on their own (for reading only). */
  chunks_text?: string[];
  frames: { id: string | null; event: string; data: string }[];
}

/** Decodes and parses the chunks exactly as the reference stream consumer does. */
export function runSse(chunks: Uint8Array[]): SseCase['frames'] {
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const frames: SseCase['frames'] = [];
  for (const chunk of chunks) frames.push(...parser.push(decoder.decode(chunk, { stream: true })));
  return frames; // the stream ended: an event without its blank line is dropped
}

const enc = new TextEncoder();
const text = (...parts: string[]) => parts.map((p) => enc.encode(p));

export function sseVectors() {
  const cases: { name: string; chunks: Uint8Array[] }[] = [];
  const add = (name: string, chunks: Uint8Array[]) => cases.push({ name, chunks });
  const ev = 'event: message.received\nid: 1\ndata: {"event_id":"evt_1"}\n\n';

  add('one event with LF line ends', text(ev));
  add('the same event split after every byte', [...enc.encode(ev)].map((b) => Uint8Array.of(b)));
  add('CRLF line ends', text('event: heartbeat\r\ndata: {"ts":1}\r\n\r\n'));
  add('CR-only line ends', text('data: x\r\rdata: y\r\r'));
  add('a CRLF split across two chunks is one line end', text('data: a\r', '\ndata: b\r', '\n\r', '\n'));
  add('mixed line ends', text('data: one\ndata: two\r\ndata: three\r\r'));
  add('a leading BOM is dropped', [Uint8Array.of(0xef, 0xbb, 0xbf), ...text('data: after the BOM\n\n')]);
  add('a leading BOM split across chunks is dropped', [Uint8Array.of(0xef), Uint8Array.of(0xbb, 0xbf, ...enc.encode('data: x\n\n'))]);
  add('only the first BOM is dropped', [Uint8Array.of(0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf), ...text('data: x\n\n')]);
  add('a multi-byte character split across chunks', [enc.encode('data: caf').slice(), Uint8Array.of(0xc3), Uint8Array.of(0xa9, ...enc.encode('\n\n'))]);
  add('invalid UTF-8 becomes U+FFFD', [Uint8Array.of(...enc.encode('data: a'), 0xff, ...enc.encode('b\n\n'))]);
  add('comments are ignored, also between fields', text(': keep-alive\ndata: one\n: in between\ndata: two\n\n'));
  add('a comment alone dispatches nothing', text(': ping\n\n'));
  add('multi-line data is joined with LF', text('data: line one\ndata: line two\ndata: line three\n\n'));
  add('no space, one space and two spaces after the colon', text('data:a\n\ndata: b\n\ndata:  c\n\n'));
  add('a field with no colon has an empty value', text('data\n\n'));
  add('an empty data line keeps its place', text('data: a\ndata:\ndata: b\n\n'));
  add('retry is not part of a frame', text('retry: 3000\n\ndata: x\nretry: 10\n\n'));
  add('unknown fields are ignored', text('foo: bar\ndata: x\nbaz\n\n'));
  add('event names, and the default "message"', text('event: heartbeat\ndata: {}\n\ndata: plain\n\nevent:\ndata: empty name\n\n'));
  add('the event name resets after each event', text('event: a\ndata: 1\n\ndata: 2\n\n'));
  add('id is kept for later events until changed', text('id: 7\ndata: a\n\ndata: b\n\nid: 8\ndata: c\n\n'));
  add('an empty id resets it', text('id: 7\ndata: a\n\nid\ndata: b\n\n'));
  add('an id containing NUL is ignored', text('id: 7\ndata: a\n\nid: 8\u00009\ndata: b\n\n'));
  add('an id on an event without data still counts', text('id: 5\n\ndata: x\n\n'));
  add('an event without data is not dispatched', text('event: nothing\n\n'));
  add('blank lines between events dispatch nothing', text('\n\n\ndata: x\n\n\n\n'));
  add('an unterminated last event is dropped', text('data: complete\n\ndata: incomplete'));
  add('an unterminated last event with its line end but no blank line is dropped', text('data: complete\n\ndata: incomplete\n'));
  add('a frame split in the middle of the field name', text('da', 'ta: x\n', '\n'));
  add('iSnap frames: heartbeat, event, reconnect_required', text(
    'event: heartbeat\ndata: {"ts":"2026-12-01T10:00:00.000Z"}\n\n',
    'event: message.received\nid: evt_KitVector0000000000000001\ndata: {"event_id":"evt_KitVector0000000000000001","event_type":"message.received"}\n\n',
    'event: reconnect_required\ndata: {"retry_after_ms":1000}\n\n',
  ));

  return {
    note:
      'Each case is a byte stream in network chunks (chunks_base64; chunks_text shows the same chunks as text where each is valid UTF-8). Decode with a streaming UTF-8 decoder that drops one leading BOM (U+FEFF) and replaces invalid bytes with U+FFFD, then parse per the WHATWG event-stream rules, carrying state across chunks. frames lists every dispatched event in order: id is the last event id (null until an id field was seen), event is the event type ("message" when none was given), data is the data buffer. retry fields and comments produce no frame. When the stream ends, an event without its terminating blank line is dropped. No case has an empty chunk: fetch streams do not deliver one.',
    cases: cases.map(({ name, chunks }): SseCase => {
      const asText = chunks.map((c) => {
        try {
          return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(c);
        } catch {
          return null;
        }
      });
      return {
        name,
        chunks_base64: chunks.map((c) => Buffer.from(c).toString('base64')),
        ...(asText.every((t) => t !== null) ? { chunks_text: asText as string[] } : {}),
        frames: runSse(chunks),
      };
    }),
  };
}
