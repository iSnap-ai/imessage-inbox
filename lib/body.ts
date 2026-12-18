/**
 * Request bodies are counted while they are read (P-9, P-53): a chunked body
 * states no length. The limit itself passes, one byte more does not.
 */
export const JSON_BODY_MAX = 4_000_000;
export const WEBHOOK_BODY_MAX = 5_000_000;

type Bytes = ReadableStream<Uint8Array>;

/**
 * The same body, broken off once it has more than `max` bytes (`over()` then
 * says so). Nothing past the limit is kept; what the sender still has to send
 * is read and dropped, so that it gets to read the answer.
 */
export function capBody(from: Bytes | null, max: number): { body: Bytes | null; over: () => boolean } {
  if (!from) return { body: null, over: () => false };
  const reader = from.getReader();
  let size = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(out) {
      const { done, value } = await reader.read();
      if (done) return out.close();
      size += value.byteLength;
      if (size <= max) return out.enqueue(value);
      out.error(new Error('body over the limit'));
      void drop(reader);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { body, over: () => size > max };
}

async function drop(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    while (!(await reader.read()).done);
  } catch {
    // the sender went away
  }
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
