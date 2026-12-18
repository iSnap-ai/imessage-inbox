import 'server-only';
import type { Runtime } from '@/lib/runtime';
import type { BusChange, BusEvent } from '@/lib/events/bus';
import type { LivePatch } from '@/lib/view';

/**
 * The browser live channel (P-27 to P-29). Patches are view models, with only
 * the fields the UI renders (no raw payloads, no metadata). Each change patch
 * carries the change_log seq as its SSE id, so a reconnecting EventSource
 * resumes with Last-Event-ID; a seq the log cannot resume from gets `resync`.
 */
export function patchFor(rt: Runtime, change: BusChange): LivePatch | null {
  switch (change.kind) {
    case 'message': {
      const message = rt.store.messageView(change.id);
      return message ? { type: 'message.upsert', message } : null;
    }
    case 'chat': {
      const chat = rt.store.chatView(change.id);
      return chat ? { type: 'chat.upsert', chat } : null;
    }
    case 'reactions':
      return { type: 'reactions', message_id: change.id, reactions: rt.store.reactionsFor(change.id) };
    case 'line': {
      const line = rt.store.lineView(change.id);
      return line ? { type: 'line.status', line } : null;
    }
    case 'quota':
      return { type: 'quota.invalidate', line_id: change.id };
  }
}

export function liveStream(rt: () => Runtime, lastEventId: string | null, signal: AbortSignal): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let ping: ReturnType<typeof setInterval> | null = null;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        try {
          controller.enqueue(enc.encode(text));
        } catch {
          close();
        }
      };
      const send = (patch: LivePatch, id?: number) => write(`${id !== undefined ? `id: ${id}\n` : ''}data: ${JSON.stringify(patch)}\n\n`);
      const close = () => {
        unsubscribe?.();
        if (ping) clearInterval(ping);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      const runtime = rt();
      write('retry: 3000\n\n');
      send({ type: 'connection', status: runtime.bus.currentStatus() });

      const since = lastEventId && /^\d+$/.test(lastEventId) ? Number(lastEventId) : null;
      if (since !== null) {
        const changes = runtime.store.changesSince(since);
        if (changes === 'resync') send({ type: 'resync' }, runtime.store.lastSeq());
        else {
          for (const c of changes) {
            const patch = patchFor(runtime, { kind: c.kind as BusChange['kind'], id: c.entity_id });
            if (patch) send(patch, c.seq);
          }
        }
      } else {
        write(`id: ${runtime.store.lastSeq()}\n\n`);
      }

      unsubscribe = runtime.bus.subscribe((e: BusEvent) => {
        if (e.type === 'change') {
          const patch = patchFor(rt(), e.change);
          if (patch) send(patch, e.seq);
        } else if (e.type === 'typing') send({ type: 'typing', chat_id: e.chatId, typing: e.typing, handle: e.handle });
        else if (e.type === 'status') send({ type: 'connection', status: e.status });
        else if (e.type === 'resync') send({ type: 'resync' }, rt().store.lastSeq());
      });
      ping = setInterval(() => write(': ping\n\n'), 15_000);
      signal.addEventListener('abort', close, { once: true });
    },
    cancel() {
      unsubscribe?.();
      if (ping) clearInterval(ping);
    },
  });
}
