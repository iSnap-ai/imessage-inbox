/** Time formats used across the inbox. Viewer local time unless stated. */

const DAY = 24 * 3600_000;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function clock(iso: string | Date): string {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/** List rows: "6:32 PM", "Yesterday", a weekday, or "Sep 15". */
export function listTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / DAY);
  if (days <= 0) return clock(d);
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString('en-US', { weekday: 'long' });
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Day lines in a thread: "Today", "Yesterday", "Monday, December 14". */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / DAY);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/** "6:32 PM" today, "Thu 6:32 PM" this week, "Dec 20, 6:32 PM" later. */
export function when(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(d) - startOfDay(now)) / DAY);
  if (days === 0) return clock(d);
  if (Math.abs(days) < 7) return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${clock(d)}`;
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${clock(d)}`;
}

/** "in 2 hours", "in 3 days" for file expiry. */
export function fromNow(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return 'now';
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `in ${hours} hour${hours === 1 ? '' : 's'}`;
  return `in ${Math.round(hours / 24)} days`;
}

/** The time in another zone: "9:00 AM". Returns null for an unknown zone. */
export function clockIn(iso: string, timeZone: string): string | null {
  try {
    return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone });
  } catch {
    return null;
  }
}

/**
 * Quiet hours from a line's activity curve: the hours with weight 0, as
 * ranges that may cross midnight ("22:00 to 7:00"). The line's clock; iSnap
 * applies them in the recipient's time.
 */
export function quietHoursText(curve: { hour: number; weight: number }[]): string {
  const quiet = new Set(curve.filter((c) => c.weight === 0).map((c) => ((c.hour % 24) + 24) % 24));
  if (quiet.size === 0) return 'None';
  if (quiet.size >= 24) return 'All day';
  const ranges: string[] = [];
  for (let h = 0; h < 24; h += 1) {
    if (!quiet.has(h) || quiet.has((h + 23) % 24)) continue; // h starts a run
    let end = h;
    while (quiet.has(end % 24)) end += 1;
    ranges.push(`${h}:00 to ${end % 24}:00`);
  }
  return `${ranges.join(', ')} (${quiet.size} hours with no sending)`;
}
