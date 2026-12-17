import 'server-only';

/**
 * Rate budget (spec §4.3, docs: errors and rate limits). One limiter per
 * process, assuming the budgets are shared with anything else on the account:
 *
 * - general: 100 requests per rolling 60 s;
 * - messages: 60 per rolling 60 s for GET and POST /v1/messages together,
 *   inside the general budget. 20 of them are reserved for sends: reads wait
 *   while fewer than 20 remain. GET /v1/messages/{id} is outside it.
 *
 * A refused request also counts, so after a 429 rate_limit_exceeded the
 * background jobs and the stream pause for 60 s (handled by the callers).
 */
export type Budget = 'general' | 'messages_read' | 'send';

const WINDOW_MS = 60_000;
export const LIMITS = { general: 100, messages: 60, sendReserve: 20 };

export class Limiter {
  private general: number[] = [];
  private messages: number[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  private prune(): void {
    const cut = this.now() - WINDOW_MS;
    while (this.general.length && this.general[0]! <= cut) this.general.shift();
    while (this.messages.length && this.messages[0]! <= cut) this.messages.shift();
  }

  /** True when a request of this kind may go now. */
  canTake(kind: Budget): boolean {
    this.prune();
    if (this.general.length >= LIMITS.general) return false;
    if (kind === 'send') return this.messages.length < LIMITS.messages;
    if (kind === 'messages_read') return this.messages.length < LIMITS.messages - LIMITS.sendReserve;
    return true;
  }

  /** Milliseconds until a token of this kind frees up (0 when one is free). */
  waitMs(kind: Budget): number {
    if (this.canTake(kind)) return 0;
    const oldest = this.general.length >= LIMITS.general ? this.general[0]! : this.messages[kind === 'send' ? 0 : this.messages.length - (LIMITS.messages - LIMITS.sendReserve)]!;
    return Math.max(1, oldest + WINDOW_MS - this.now());
  }

  record(kind: Budget): void {
    const t = this.now();
    this.general.push(t);
    if (kind !== 'general') this.messages.push(t);
  }

  /** Waits for a token, then records it. */
  async take(kind: Budget, signal?: AbortSignal): Promise<void> {
    for (;;) {
      const wait = this.waitMs(kind);
      if (wait === 0) break;
      if (signal?.aborted) throw signal.reason;
      await new Promise((r) => setTimeout(r, Math.min(wait, 1_000)));
    }
    this.record(kind);
  }
}
