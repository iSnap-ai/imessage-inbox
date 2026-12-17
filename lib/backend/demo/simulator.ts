import type { IdMaker, Rng } from './ids';

/**
 * Emits events in iSnap's exact six-field envelope (docs: event catalog
 * "Envelope"): event_id, event_type, api_version 'v1', created_at, trace_id,
 * and data with metadata and line_metadata. The body goes to the sink as a
 * JSON string, exactly as a webhook or the event stream delivers it, so demo
 * events pass the SDK's parseWebhookEvent like real ones.
 *
 * Adversarial delivery (spec §4.4): about 5% of events are delivered twice
 * with the same event_id, to exercise deduplication.
 */
export type Sink = (raw: string) => Promise<void>;

export interface Envelope {
  event_id: string;
  event_type: string;
  api_version: 'v1';
  created_at: string;
  trace_id: string;
  data: Record<string, unknown> & { metadata: Record<string, unknown> | null; line_metadata: Record<string, unknown> | null };
}

export class Simulator {
  private sink: Sink | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly ids: IdMaker,
    private readonly rng: Rng,
    private readonly speed: number,
    private readonly duplicateRate = 0.05,
  ) {}

  attach(sink: Sink): void {
    this.sink = sink;
  }

  detach(): void {
    this.sink = null;
    this.clear();
  }

  clear(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  /** Runs `fn` after `ms` of demo time (scaled by DEMO_SPEED). */
  after(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms / this.speed);
    this.timers.add(t);
  }

  envelope(
    eventType: string,
    data: Record<string, unknown>,
    metadata: Record<string, unknown> | null = null,
    lineMetadata: Record<string, unknown> | null = null,
  ): Envelope {
    return {
      event_id: this.ids.id('evt'),
      event_type: eventType,
      api_version: 'v1',
      created_at: new Date().toISOString(),
      trace_id: this.ids.traceId(),
      data: { ...data, metadata, line_metadata: lineMetadata },
    };
  }

  /** Delivers one event, in order with the ones before it. */
  emit(eventType: string, data: Record<string, unknown>, metadata: Record<string, unknown> | null = null, lineMetadata: Record<string, unknown> | null = null): Promise<void> {
    const raw = JSON.stringify(this.envelope(eventType, data, metadata, lineMetadata));
    const sent = this.deliver(raw);
    if (this.rng() < this.duplicateRate) this.after(300, () => void this.deliver(raw));
    return sent;
  }

  private deliver(raw: string): Promise<void> {
    const sink = this.sink;
    if (!sink) return Promise.resolve();
    this.queue = this.queue.then(() => sink(raw)).catch(() => undefined);
    return this.queue;
  }
}
