/**
 * Logging with an allowlist (spec §8). Only these fields are ever written:
 * event types, ids, codes, statuses, trace and request ids, durations and
 * counts. Bodies, handles, names, file names, metadata, URLs (upload and
 * download URLs are secrets while valid), headers and search terms never are.
 */
const ALLOWED = new Set([
  'event_type',
  'event_id',
  'message_id',
  'chat_id',
  'line_id',
  'attachment_id',
  'webhook_id',
  'delivery_id',
  'code',
  'status',
  'state',
  'traceId',
  'requestId',
  'duration_ms',
  'count',
  'retry_after_s',
  'mode',
  'job',
]);

type Fields = Record<string, unknown>;
type Sink = (line: string) => void;

let sink: Sink = (line) => console.log(line);

/** Tests replace the sink to assert what is written. */
export function setLogSink(next: Sink): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

function clean(fields: Fields | undefined): Fields {
  const out: Fields = {};
  if (!fields) return out;
  for (const [key, value] of Object.entries(fields)) {
    if (!ALLOWED.has(key)) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) {
      out[key] = value;
    }
  }
  return out;
}

function write(level: 'info' | 'warn' | 'error', msg: string, fields?: Fields): void {
  sink(JSON.stringify({ level, msg, ...clean(fields) }));
}

export const log = {
  info: (msg: string, fields?: Fields) => write('info', msg, fields),
  warn: (msg: string, fields?: Fields) => write('warn', msg, fields),
  error: (msg: string, fields?: Fields) => write('error', msg, fields),
};
