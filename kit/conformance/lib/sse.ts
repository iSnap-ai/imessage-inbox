import { request, type IncomingHttpHeaders, type ClientRequest } from 'node:http';

/**
 * Reads `GET /api/live` as raw bytes and splits it into blocks, following
 * the event-stream rules: lines end with CRLF, LF or CR; `field: value` with
 * one optional space after the colon; a line starting with `:` is a comment;
 * a blank line ends a block. A block keeps every field in order, so a bare
 * `id:` block, a `retry:` block and a comment block can all be seen.
 */
export interface Block {
  fields: [string, string][];
  comments: string[];
  /** Milliseconds since the connection opened. */
  at: number;
}

export const field = (b: Block, name: string): string | undefined => b.fields.find(([k]) => k === name)?.[1];
export const hasField = (b: Block, name: string) => b.fields.some(([k]) => k === name);

export class LiveReader {
  status = 0;
  headers: IncomingHttpHeaders = {};
  readonly blocks: Block[] = [];
  private req: ClientRequest | null = null;
  private waiters: (() => void)[] = [];
  private buffer = '';
  private current: Block | null = null;
  private opened = 0;
  private decoder = new TextDecoder('utf-8');
  ended = false;

  /** Opens the channel; resolves once the headers arrive. */
  open(baseURL: string, o: { since?: string; lastEventId?: string; cookie?: string; acceptEncoding?: string } = {}): Promise<this> {
    const url = new URL(`/api/live${o.since !== undefined ? `?since=${encodeURIComponent(o.since)}` : ''}`, baseURL);
    const headers: Record<string, string> = { accept: 'text/event-stream' };
    if (o.lastEventId !== undefined) headers['last-event-id'] = o.lastEventId;
    if (o.cookie) headers.cookie = o.cookie;
    if (o.acceptEncoding) headers['accept-encoding'] = o.acceptEncoding;
    this.opened = Date.now();
    return new Promise((resolve, reject) => {
      this.req = request({ host: url.hostname, port: url.port, path: url.pathname + url.search, headers }, (res) => {
        this.status = res.statusCode ?? 0;
        this.headers = res.headers;
        res.on('data', (chunk: Buffer) => this.push(this.decoder.decode(chunk, { stream: true })));
        res.on('end', () => this.finish());
        res.on('error', () => this.finish());
        resolve(this);
      });
      this.req.on('error', (e) => (this.status ? this.finish() : reject(e)));
      this.req.end();
    });
  }

  close(): void {
    this.req?.destroy();
    this.finish();
  }

  private finish(): void {
    this.ended = true;
    this.wake();
  }

  private wake(): void {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  private push(text: string): void {
    this.buffer += text;
    for (;;) {
      const m = /\r\n|\r|\n/.exec(this.buffer);
      if (!m) break;
      // A CR at the very end may be the first half of a CRLF: wait for more.
      if (m[0] === '\r' && m.index === this.buffer.length - 1) break;
      const line = this.buffer.slice(0, m.index);
      this.buffer = this.buffer.slice(m.index + m[0].length);
      this.line(line);
    }
    this.wake();
  }

  private line(line: string): void {
    if (line === '') {
      if (this.current) this.blocks.push(this.current);
      this.current = null;
      return;
    }
    this.current ??= { fields: [], comments: [], at: Date.now() - this.opened };
    if (line.startsWith(':')) {
      this.current.comments.push(line.slice(1));
      return;
    }
    const colon = line.indexOf(':');
    const name = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    this.current.fields.push([name, value]);
  }

  /** Waits until `pred` holds for the blocks so far; fails after `ms`. */
  async until(pred: (blocks: Block[]) => boolean, ms: number, what: string): Promise<Block[]> {
    const deadline = Date.now() + ms;
    while (!pred(this.blocks)) {
      if (this.ended) throw new Error(`live channel closed before ${what}`);
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`no ${what} within ${ms} ms; blocks: ${JSON.stringify(this.blocks).slice(0, 1500)}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, left);
        this.waiters.push(() => (clearTimeout(t), resolve()));
      });
    }
    return this.blocks;
  }

  /** The data blocks parsed as JSON, with their id when they have one. */
  patches(): { id: string | undefined; data: Record<string, unknown> }[] {
    return this.blocks.filter((b) => hasField(b, 'data')).map((b) => ({ id: field(b, 'id'), data: JSON.parse(b.fields.filter(([k]) => k === 'data').map(([, v]) => v).join('\n')) }));
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
