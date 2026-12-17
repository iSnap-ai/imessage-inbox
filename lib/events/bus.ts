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
  | { type: 'status'; status: LiveStatus }
  | { type: 'resync' };

type Listener = (e: BusEvent) => void;

export class Bus {
  private listeners = new Set<Listener>();
  private status: LiveStatus = { state: 'reconnecting' };
  private syncing = false;

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  publish(e: BusEvent): void {
    if (e.type === 'status') {
      this.status = e.status;
      if (this.syncing) return; // shown once the sync ends
    }
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch {
        // one broken subscriber must not stop the others
      }
    }
  }

  /** The connection status, or `syncing` while a reconcile runs. */
  currentStatus(): LiveStatus {
    return this.syncing ? { state: 'syncing' } : this.status;
  }

  /** Reconcile sets this around its run; the underlying status is kept. */
  setSyncing(on: boolean): void {
    if (this.syncing === on) return;
    this.syncing = on;
    const status = this.currentStatus();
    for (const fn of this.listeners) {
      try {
        fn({ type: 'status', status });
      } catch {
        // ignore
      }
    }
  }
}
