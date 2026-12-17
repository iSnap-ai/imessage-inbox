'use client';
import Link from 'next/link';
import { useLive } from '@/client/live';
import { lineBadge, lineDot, lineLabel, shortDate } from '@/client/format';
import { IconInfo, IconPlus } from './Icons';
import styles from './List.module.css';
import ui from './ui.module.css';

const DOT = { ok: ui.dotOk, warn: ui.dotWarn, bad: ui.dotBad, off: ui.dotOff };

/** C2: the line switcher, with status dots, kind badges, lifecycle notes and unread totals. */
export function LineSidebar({ selected, activeLineId }: { selected: string | null; activeLineId?: string }) {
  const { lines } = useLive();
  const total = lines.reduce((n, l) => n + l.unread, 0);
  return (
    <div className={styles.sidebarInner}>
      <div className={styles.sidebarHead}>
        <span className={styles.sidebarTitle}>Lines</span>
        <Link href={`/new${selected ? `?line=${selected}` : ''}`} className={ui.icon} aria-label="New conversation" title="New conversation">
          <IconPlus />
        </Link>
      </div>
      <div className={`${styles.lineRow} ${!selected && !activeLineId ? styles.lineRowActive : ''}`}>
        <Link href="/inbox" className={styles.lineLink} aria-current={!selected && !activeLineId ? 'page' : undefined}>
          <span className={`${ui.dot} ${ui.dotOk}`} aria-hidden="true" />
          <span className={styles.lineText}>
            <span className={styles.lineLabel}>All lines</span>
          </span>
          {total > 0 && <span className={styles.count} aria-label={`${total} unread`}>{total}</span>}
        </Link>
      </div>
      {lines.map((line) => {
        const dot = lineDot(line);
        const active = selected === line.id || activeLineId === line.id;
        const notes = [
          line.status === 'reserved' && 'Not ready to send',
          line.cancel_at && `Ends ${shortDate(line.cancel_at)}`,
          line.pending_variant && `Becomes ${line.pending_variant.inbound_only ? 'inbound-only' : 'two-way'} on ${shortDate(line.pending_variant.effective_at)}`,
        ].filter(Boolean);
        return (
          <div key={line.id} className={`${styles.lineRow} ${active ? styles.lineRowActive : ''}`}>
            <Link href={`/inbox?line=${line.id}`} className={styles.lineLink} aria-current={selected === line.id ? 'page' : undefined} title={`${lineLabel(line)}: ${dot.label}`}>
              <span className={`${ui.dot} ${DOT[dot.tone]}`} role="img" aria-label={dot.label} />
              <span className={styles.lineText}>
                <span className={styles.lineLabel}>{lineLabel(line)}</span>
                <span className={styles.lineMeta}>{[lineBadge(line), ...notes].join(' · ')}</span>
              </span>
              {line.unread > 0 && <span className={styles.count} aria-label={`${line.unread} unread`}>{line.unread}</span>}
            </Link>
            <Link href={`/lines/${line.id}`} className={`${ui.icon} ${styles.lineInfo}`} aria-label={`Line details: ${lineLabel(line)}`} title="Line details">
              <IconInfo size={16} />
            </Link>
          </div>
        );
      })}
    </div>
  );
}
