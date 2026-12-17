import type { LiveStatus } from '@/lib/view';

/**
 * In-process bus from the event pipeline to the browser channel (/api/live).
 * One process only (spec §3): a fork that runs several instances needs a
 * shared bus.
 */
export type BusChange =
  | { kind: 'message'; id: string }
  | { kind: 'chat'; id: string }
  | { kind: 'line'; id: string }
  | { kind: 'quota'; id: string }
  | { kind: 'reactions'; id: string };

export type BusEvent =
  | { type: 'change'; seq: number; change: BusChange }
  | { type: 'typing'; chatId: string; typing: boolean; handle: string | null }
  | { type: 'status'; status: LiveStatus };

type Listener = (e: BusEvent) => void;

export class Bus {
  private listeners = new Set<Listener>();
  private status: LiveStatus = { state: 'reconnecting' };

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  publish(e: BusEvent): void {
    if (e.type === 'status') this.status = e.status;
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch {
        // one broken subscriber must not stop the others
      }
    }
  }

  currentStatus(): LiveStatus {
    return this.status;
  }
}
