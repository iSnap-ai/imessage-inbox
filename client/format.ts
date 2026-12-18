import type { ChatView, LineView } from '@/lib/view';

/**
 * Display helpers for the browser. Kept free of the phone library to keep
 * the bundle small: the server already normalized every handle to E.164.
 */
export function formatHandle(handle: string): string {
  const us = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(handle);
  return us ? `(${us[1]}) ${us[2]}-${us[3]}` : handle;
}

/** Name from message.received, else the formatted handle. Rendered as text, never HTML. */
export function chatName(chat: ChatView): string {
  if (chat.is_group) return chat.contact_name ?? `Group · ${chat.member_count ?? ''}`.trim();
  return chat.contact_name ?? formatHandle(chat.contact_handle);
}

export function initial(name: string): string {
  const c = name.replace(/[^\p{L}\p{N}]/gu, '').charAt(0);
  return c ? c.toUpperCase() : '#';
}

/** The line label: metadata.inbox_label, else the number, else "Shared line". */
export function lineLabel(line: LineView): string {
  if (line.label) return line.label;
  if (line.phone_number) return formatHandle(line.phone_number);
  return line.shared ? 'Shared line' : 'Line without a number yet';
}

/** The kind badge of a line. */
export function lineBadge(line: LineView): string {
  if (line.test_line) return 'Test';
  if (line.inbound_only) return 'Inbound-only';
  if (line.shared) return 'Shared';
  if (line.billing_tier === 'byod_android') return 'BYOD Android';
  if (line.byod) return 'BYOD Mac';
  if (line.billing_tier === 'rental_android') return 'Android';
  return 'iPhone';
}

/** The status dot of a line: red, amber or green, with the words for screen readers. */
export function lineDot(line: LineView): { tone: 'bad' | 'warn' | 'ok' | 'off'; label: string } {
  const p = line.protection?.state;
  if (line.ended || !line.in_list) return { tone: 'off', label: line.ended ? 'Ended' : 'Not in your lines' };
  if (line.in_attention || line.apple_id_flagged || line.last_line_event === 'line.offline' || line.last_line_event === 'line.disconnected' || p === 'paused' || p === 'protect' || p === 'down') {
    return { tone: 'bad', label: 'Needs attention' };
  }
  if (line.last_line_event === 'line.degraded' || p === 'slowed' || line.cancel_at) return { tone: 'warn', label: line.cancel_at ? 'Ending' : 'Degraded' };
  if (line.status === 'reserved') return { tone: 'warn', label: 'Not ready to send' };
  return { tone: 'ok', label: 'Working' };
}

export function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
