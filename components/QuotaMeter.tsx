'use client';
import { useEffect, useRef, useState } from 'react';
import type { ChatView, QuotaView } from '@/lib/view';
import { api } from '@/client/api';
import { useLive } from '@/client/live';
import { clock } from '@/lib/copy/time';
import { useNow } from '@/client/useNow';
import styles from './Composer.module.css';

const REPLY_WINDOW_MS = 24 * 3600_000;

/**
 * I2: the sending limits next to the composer, from GET /v1/lines/{id}/quota.
 * Refreshed at most every 10 s, after a send and on line.quota_* events.
 * Counters are rolling: nothing resets at midnight. Defaults differ by line
 * kind, so they are read, never hard-coded.
 */
export function QuotaMeter({ lineId, chat }: { lineId: string; chat: ChatView | null }) {
  const { quotaVersion } = useLive();
  const version = quotaVersion[lineId] ?? 0;
  const [q, setQ] = useState<QuotaView | null>(null);
  const last = useRef(0);
  const now = useNow();
  useEffect(() => {
    const wait = Math.max(0, 10_000 - (Date.now() - last.current));
    const t = setTimeout(() => {
      last.current = Date.now();
      void api.lineQuota(lineId).then(setQ).catch(() => undefined);
    }, wait);
    return () => clearTimeout(t);
  }, [lineId, version]);
  if (!q) return null;
  const bucket = (label: string, b: QuotaView['messages']) => (
    <span className={b.warning || b.used >= b.limit ? styles.quotaWarn : undefined}>
      {label} {b.used}/{b.limit}
      {b.used >= b.limit && ` · room at ${b.frees_at ? clock(b.frees_at) : 'no known time'}`}
    </span>
  );
  // Reply lane: from chat.health.last_inbound_at, never from the local store; with no health, no chip.
  const lastIn = chat?.health?.last_inbound_at;
  const replyLane = lastIn && now - Date.parse(lastIn) < REPLY_WINDOW_MS;
  return (
    <div className={styles.quota} aria-label="Sending limits">
      {bucket('New contacts', q.new_contacts)}
      {bucket('Messages', q.messages)}
      {bucket('Hourly', q.hourly)}
      {replyLane && (
        <span
          title="Replies to someone who wrote in the last 24 h skip the hourly and 24-hour limits and quiet hours. The per-minute limit and spacing still apply."
          style={{ color: 'var(--success)' }}
        >
          Reply lane · {q.replies.used}/{q.replies.limit} replies today
        </span>
      )}
    </div>
  );
}
