'use client';
import Link from 'next/link';
import type { ChatView } from '@/lib/view';
import { chatName, initial } from '@/client/format';
import { shown } from '@/client/text';
import { listTime } from '@/lib/copy/time';
import { IconCheck, IconChecks, IconClock } from './Icons';
import styles from './List.module.css';
import ui from './ui.module.css';

/** A row of the conversation list: avatar, name, time, preview, our last message's receipt glyph, one state chip, unread. */
export function ChatRow({ chat, href, selected, notDelivered }: { chat: ChatView; href: string; selected: boolean; notDelivered: boolean }) {
  const name = chatName(chat);
  const p = chat.preview;
  let preview = '';
  if (p) {
    const text = shown(p.body ?? (p.has_attachment ? 'Sent a file' : ''));
    preview = p.direction === 'outbound' && !p.system ? `You: ${text}` : text;
  }
  const chip = stateChip(chat, notDelivered);
  return (
    <li>
      <Link href={href} className={`${styles.row} ${chat.unread > 0 ? styles.unreadRow : ''}`} aria-current={selected ? 'page' : undefined} data-chat-row={chat.id}>
        <span className={ui.avatar} aria-hidden="true">{initial(name)}</span>
        <span className={styles.rowMain}>
          <span className={styles.rowTop}>
            <span className={styles.rowName}>{name}</span>
          </span>
          <span className={styles.rowPreview}>
            {p?.direction === 'outbound' && <Glyph status={p.status} service={p.service} />}
            <span className={styles.rowPreviewText}>{preview}</span>
          </span>
        </span>
        <span className={styles.rowSide}>
          <span className={styles.rowTime}>{listTime(chat.last_message_at)}</span>
          {chat.unread > 0 && <span className={styles.count} aria-label={`${chat.unread} unread`}>{chat.unread}</span>}
          {chip}
        </span>
      </Link>
    </li>
  );
}

/** A clock while held or queued, then sent, delivered, read. SMS and RCS stop at sent. */
function Glyph({ status, service }: { status: string; service: string | null }) {
  const sms = service === 'SMS' || service === 'RCS';
  if (status === 'queued' || status === 'scheduled') return <span title="Waiting to leave"><IconClock /></span>;
  if (status === 'sent' || (sms && (status === 'delivered' || status === 'read'))) return <span title="Sent"><IconCheck /></span>;
  if (status === 'delivered') return <span title="Delivered"><IconChecks /></span>;
  if (status === 'read') return <span title="Read" style={{ color: 'var(--accent)' }}><IconChecks /></span>;
  return null;
}

/** At most one chip, and only when attention is needed. */
function stateChip(chat: ChatView, notDelivered: boolean) {
  if (notDelivered || chat.preview?.status === 'failed') return <span className={`${ui.chip} ${ui.chipDanger}`}>{notDelivered ? 'Not delivered' : 'Failed'}</span>;
  const h = chat.health;
  if (h?.status === 'opted_out') return <span className={`${ui.chip} ${ui.chipDanger}`}>Opted out</span>;
  if (h?.status === 'critical') return <span className={`${ui.chip} ${ui.chipDanger}`}>At risk</span>;
  if (h?.status === 'at_risk') return <span className={`${ui.chip} ${ui.chipWarning}`}>{h.unanswered_outbound} unanswered</span>;
  return null;
}
