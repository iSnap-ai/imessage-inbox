import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as attachments from '@/app/api/attachments/route';
import { drain } from '@/lib/body';
import { getRuntime } from '@/lib/runtime';

/**
 * The upload route answers some requests before their body has ended. On a
 * real socket that asks for the connection to close (`Connection: close`, as
 * a proxy in front often speaks), the answer must still reach a sender that
 * writes its whole body first, as a proxy does.
 */
const MB = 1024 * 1024;
const SIZE = 24 * MB;

/** As Next.js hands a request to a route: its body is read only when pulled. */
function toRequest(req: IncomingMessage): Request {
  const chunks = req[Symbol.asyncIterator]();
  const body =
    req.method === 'GET' || req.method === 'HEAD'
      ? null
      : new ReadableStream<Uint8Array>(
          {
            async pull(c) {
              const { done, value } = await chunks.next();
              if (done) c.close();
              else c.enqueue(new Uint8Array(value as Buffer));
            },
            async cancel() {
              await chunks.return?.();
            },
          },
          { highWaterMark: 0 },
        );
  return new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body, duplex: 'half' } as RequestInit);
}

async function answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const handler = attachments[req.method as keyof typeof attachments] as (r: Request) => Promise<Response>;
  const out = await handler(toRequest(req));
  res.writeHead(out.status, Object.fromEntries(out.headers));
  if (out.body) for await (const chunk of out.body) res.write(chunk);
  res.end();
}

/** Writes the whole request, as a proxy does, then reads the answer until the connection closes. */
function send(port: number, o: { method?: string; chunked?: boolean; headers?: Record<string, string> }): Promise<{ written: boolean; status: number | null; error: string | null }> {
  return new Promise((done) => {
    const socket = connect(port, '127.0.0.1');
    let got = '';
    let error: string | null = null;
    let written = false;
    const head = [
      `${o.method ?? 'POST'} /api/attachments HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      'Content-Type: multipart/form-data; boundary=b',
      'Connection: close',
      o.chunked ? 'Transfer-Encoding: chunked' : `Content-Length: ${SIZE}`,
      ...Object.entries(o.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
      '',
      '',
    ].join('\r\n');
    socket.on('data', (d) => (got += d.toString('latin1')));
    socket.on('error', (e: NodeJS.ErrnoException) => (error = e.code ?? e.message));
    socket.on('close', () => done({ written, status: Number(/^HTTP\/1\.1 (\d{3})/.exec(got)?.[1]) || null, error }));
    socket.write(head);
    const piece = Buffer.alloc(64 * 1024, 120);
    let sent = 0;
    const pump = () => {
      while (sent < SIZE && !socket.destroyed) {
        sent += piece.length;
        const chunk = o.chunked ? Buffer.concat([Buffer.from(`${piece.length.toString(16)}\r\n`), piece, Buffer.from('\r\n')]) : piece;
        if (!socket.write(chunk)) return void socket.once('drain', pump);
      }
      if (!socket.destroyed) socket.write(o.chunked ? '0\r\n\r\n' : '', () => (written = !socket.destroyed));
    };
    pump();
  });
}

let server: Server;
let port = 0;
beforeAll(async () => {
  server = createServer((req, res) => void answer(req, res).catch(() => res.destroy()));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
afterEach(() => vi.unstubAllEnvs());

describe('an answer of the upload route that comes before the body has ended', () => {
  it.each([false, true])('reaches a sender that writes all of its 24 MB first (chunked: %s)', async (chunked) => {
    vi.stubEnv('APP_PASSWORD', 'conformance-pass');
    expect(await send(port, { chunked }), 'no session').toEqual({ written: true, status: 401, error: null });
    expect(await send(port, { chunked, headers: { Origin: 'https://elsewhere.example.com' } }), 'another origin').toEqual({ written: true, status: 403, error: null });
    vi.stubEnv('APP_PASSWORD', '');
    const env = getRuntime().env;
    const before = env.maxUploadBytes;
    env.maxUploadBytes = 1_000_000;
    try {
      expect(await send(port, { chunked }), 'over the limit').toEqual({ written: true, status: 413, error: null });
      expect(await send(port, { chunked, method: 'PUT' }), 'a method it does not take').toEqual({ written: true, status: 405, error: null });
    } finally {
      env.maxUploadBytes = before;
    }
  });
});

describe('a body that is dropped', () => {
  it('is read to its end, and a sender that takes too long is cut off', async () => {
    let read = 0;
    const finite = new ReadableStream<Uint8Array>({ pull: (c) => (read < 5 ? (read++, c.enqueue(new Uint8Array(10))) : c.close()) });
    await drain(finite);
    expect(read).toBe(5);

    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined), cancel: () => void (cancelled = true) });
    const started = Date.now();
    await drain(endless, 50);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    expect(cancelled, 'its connection is closed').toBe(true);
    expect(await Promise.race([drain(null), drain(finite)]).then(() => 'at once')).toBe('at once'); // nothing, or already read
  });
});
