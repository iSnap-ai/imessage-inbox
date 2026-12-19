/**
 * Waits that iSnap asks for (`retry_after`, `retry_after_ms`) start and stop
 * loops here, so a value that makes no sense must not end one: it could stop
 * every job until a restart, or turn a loop into one that never waits.
 */

/** The longest wait iSnap may ask for, in seconds: one hour. */
export const MAX_WAIT_S = 3_600;

/** The longest delay a timer takes: above 2^31 − 1 ms, setTimeout fires at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * A wait iSnap gives, in seconds, or null when it gives none: anything but a
 * finite number above zero (a text, a negative number, a number too large to
 * read, which JSON makes Infinity) counts as none. A longer one is cut to an
 * hour. The caller decides what none means: 60 s after a 429
 * `rate_limit_exceeded`, the back-off elsewhere.
 */
export function waitSeconds(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.min(value, MAX_WAIT_S);
}

/** A timer delay as setTimeout takes it: 0 to 2^31 − 1 ms. */
export function timerMs(ms: number): number {
  return Math.min(Math.max(Number.isNaN(ms) ? 0 : ms, 0), MAX_TIMER_MS);
}
