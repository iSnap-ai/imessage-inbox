/**
 * A spec-compliant Server-Sent Events frame parser (WHATWG HTML, "Parsing an
 * event stream"). It handles CRLF, CR and LF line ends, a CR split across two
 * chunks, comment lines, and the `id`, `event` and `data` fields (multi-line
 * data is joined with "\n"). Used by the iSnap event stream consumer.
 */
export interface SseFrame {
  id: string | null;
  event: string;
  data: string;
}

export class SseParser {
  private buffer = '';
  private skipLeadingLf = false;
  private data: string[] = [];
  private event = '';
  private id: string | null = null;
  private lastId: string | null = null;

  /** Feeds one decoded chunk; returns the frames it completed. */
  push(chunk: string): SseFrame[] {
    if (chunk === '') return []; // an empty chunk changes nothing, not even a CR waiting for its LF
    let text = chunk;
    if (this.skipLeadingLf && text.startsWith('\n')) text = text.slice(1);
    this.skipLeadingLf = false;
    this.buffer += text;
    const frames: SseFrame[] = [];
    let start = 0;
    for (let i = 0; i < this.buffer.length; i += 1) {
      const c = this.buffer[i];
      if (c !== '\n' && c !== '\r') continue;
      const line = this.buffer.slice(start, i);
      if (c === '\r') {
        if (i + 1 < this.buffer.length) {
          if (this.buffer[i + 1] === '\n') i += 1;
        } else {
          this.skipLeadingLf = true; // the LF of a CRLF may come in the next chunk
        }
      }
      start = i + 1;
      const frame = this.line(line);
      if (frame) frames.push(frame);
    }
    this.buffer = this.buffer.slice(start);
    return frames;
  }

  private line(line: string): SseFrame | null {
    if (line === '') return this.dispatch();
    if (line.startsWith(':')) return null; // comment
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    switch (field) {
      case 'data':
        this.data.push(value);
        break;
      case 'event':
        this.event = value;
        break;
      case 'id':
        if (!value.includes('\0')) this.id = value;
        break;
      default:
        break; // `retry` and unknown fields are ignored
    }
    return null;
  }

  private dispatch(): SseFrame | null {
    if (this.id !== null) this.lastId = this.id;
    const frame = this.data.length > 0 ? { id: this.lastId, event: this.event || 'message', data: this.data.join('\n') } : null;
    this.data = [];
    this.event = '';
    this.id = null;
    return frame;
  }
}
