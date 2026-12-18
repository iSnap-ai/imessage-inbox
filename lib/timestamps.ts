/**
 * Timestamps as they are stored and served (kit/PORTING.md P-62): UTC with
 * milliseconds. They are compared as text, so every time iSnap sends goes
 * through here, whatever its precision or offset. Only the fields the views
 * name: a line's or a message's metadata is the customer's own.
 */
export function isoMs(v: string | null): string | null {
  const at = v === null ? NaN : Date.parse(v);
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

/** A time from iSnap in the stored form; text that is not a date stays as it was sent, nothing is null. */
export function stamp(v: string): string;
export function stamp(v: string | null | undefined): string | null;
export function stamp(v: string | null | undefined): string | null {
  return v ? (isoMs(v) ?? v) : (v ?? null);
}
