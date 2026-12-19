/**
 * Request bodies are counted while they are read (P-9, P-53): a chunked body
 * states no length. The limit itself passes, one byte more does not.
 */
export const JSON_BODY_MAX = 4_000_000;
export const WEBHOOK_BODY_MAX = 5_000_000;

/**
 * The longest a refused sender may go on sending: then its connection is
 * closed. A slow sender cannot hold a connection longer.
 */
export const DRAIN_MAX_MS = 30_000;

type Bytes = ReadableStream<Uint8Array>;

/**
 * The same body, broken off once it has more than `max` bytes (`over()` then
 * says so). Nothing past the limit is kept; what the sender still has to send
 * is read and dropped, so that it gets to read the answer. `drained` settles
 * once the body has ended, or the sender went away or took too long.
 */
export function capBody(from: Bytes | null, max: number): { body: Bytes | null; over: () => boolean; drained: Promise<void> } {
  if (!from) return { body: null, over: () => false, drained: Promise.resolve() };
  const reader = from.getReader();
  let ended!: () => void;
  const drained = new Promise<void>((resolve) => (ended = resolve));
  let size = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(out) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        ended(); // the sender went away
        throw err;
      }
      if (chunk.done) {
        ended();
        return out.close();
      }
      size += chunk.value.byteLength;
      if (size <= max) return out.enqueue(chunk.value);
      out.error(new Error('body over the limit'));
      void drop(reader, DRAIN_MAX_MS).then(ended);
    },
    cancel: (reason) => {
      ended();
      return reader.cancel(reason);
    },
  });
  return { body, over: () => size > max, drained };
}

/**
 * Reads what is left of a request body and drops it. An answer sent before
 * the body has ended loses its way: when the request asked for the connection
 * to close (`Connection: close`, or HTTP/1.0, which a proxy in front often
 * speaks), Node closes it as soon as the answer is sent, and a sender that is
 * still writing gets a reset instead of the answer (a proxy then answers 502).
 * A body nobody reads, or one already read, settles at once.
 */
export function drain(body: Bytes | null, maxMs = DRAIN_MAX_MS): Promise<void> {
  if (!body || body.locked) return Promise.resolve();
  return drop(body.getReader(), maxMs);
}

/** Reads to the end and drops it; after `maxMs` it stops and closes the source. */
async function drop(reader: ReadableStreamDefaultReader<Uint8Array>, maxMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      reader.cancel().catch(() => undefined); // closes the connection of a sender that takes too long
      resolve();
    }, maxMs);
  });
  const read = (async () => {
    try {
      while (!(await reader.read()).done);
    } catch {
      // the sender went away
    }
  })();
  await Promise.race([read, late]);
  clearTimeout(timer);
}

/**
 * The answer, finished only once the request body has ended. Its first bytes
 * go out at once, so a sender that reads early may stop sending; an answer
 * with no body waits for the drain.
 */
export async function afterBody(res: Response, drained: Promise<void>): Promise<Response> {
  if (!res.body) {
    await drained;
    return res;
  }
  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(out) {
      const { done, value } = await reader.read();
      if (!done) return out.enqueue(value);
      await drained;
      out.close();
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** The body as text (UTF-8), or null when it has more than `max` bytes. */
export async function readText(req: Request, max: number): Promise<string | null> {
  const sent = capBody(req.body, max);
  try {
    return await new Response(sent.body).text();
  } catch (err) {
    if (sent.over()) return null;
    throw err;
  }
}
