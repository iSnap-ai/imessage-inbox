'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { CardInput, LookupView, Participant } from '@/lib/view';
import { api, ApiFailure } from '@/client/api';
import { stamp, upsertChats, useLive } from '@/client/live';
import { chatName, formatHandle, lineLabel } from '@/client/format';
import { canMarkRead, canShareContactCard, capActive, isImessageLine } from '@/lib/gating';
import { refusalSentence } from '@/lib/copy/errors';
import { listTime } from '@/lib/copy/time';
import { LookupBadge } from './LookupBadge';
import { IconClose } from './Icons';
import styles from './Panel.module.css';
import ui from './ui.module.css';

/** The contact panel: health (I9), participants (I7), shared-line number (I11), lookup (I1), read receipts (C9), contact card (O6). */
export function ContactPanel({ chatId, onClose }: { chatId: string; onClose: () => void }) {
  const live = useLive();
  const chat = live.chats[chatId];
  const line = live.lines.find((l) => l.id === chat?.line_id);
  const [members, setMembers] = useState<{ chatId: string; items: Participant[] } | null>(null);
  const participants = members?.chatId === chatId ? members.items : null;
  const [status, setStatus] = useState<string | null>(null);
  const [lookup, setLookup] = useState<LookupView | null>(null);
  const [card, setCard] = useState<CardInput & { phone?: string; key?: string }>({ first_name: '' });
  const [showCard, setShowCard] = useState(false);

  const isGroup = chat?.is_group;
  useEffect(() => {
    if (isGroup) void api.participants(chatId).then((items) => setMembers({ chatId, items })).catch(() => setMembers({ chatId, items: [] }));
  }, [chatId, isGroup]);

  if (!chat || !line) return null;
  const receipts = canMarkRead({ line, chat });
  const cardGate = canShareContactCard({ line, chat, trialKey: live.app?.key_kind === 'trial' });
  const h = chat.health;

  async function shareCard() {
    // The key is held with this card: a repeat after queueing returns 409, never a second card.
    const key = card.key ?? crypto.randomUUID();
    setCard((c) => ({ ...c, key }));
    try {
      await api.shareCard(chatId, key, {
        first_name: card.first_name,
        last_name: card.last_name || undefined,
        phone_numbers: card.phone ? [card.phone] : undefined,
        organization: card.organization || undefined,
      });
      setStatus('Contact card queued. Its real status shows in the thread.');
      setShowCard(false);
      setCard({ first_name: '' });
    } catch (err) {
      setStatus(err instanceof ApiFailure ? `${refusalSentence(err.error)} Check the thread before sending it again.` : 'Not sent.');
    }
  }

  return (
    <div className={styles.panel}>
      <div className={styles.headRow}>
        <h2 className={styles.title}>{chatName(chat)}</h2>
        <button type="button" className={ui.icon} aria-label="Close contact details" onClick={onClose}>
          <IconClose />
        </button>
      </div>
      <dl className={styles.kv}>
        <dt>Handle</dt>
        <dd>{formatHandle(chat.contact_handle)}</dd>
        <dt>Line</dt>
        <dd>
          <Link href={`/lines/${line.id}`}>{lineLabel(line)}</Link>
        </dd>
        {chat.last_service && (
          <>
            <dt>Service</dt>
            <dd>{chat.last_service}</dd>
          </>
        )}
        {h && (
          <>
            <dt>Health</dt>
            <dd>
              {h.status === 'opted_out' ? 'Opted out' : h.status === 'at_risk' ? `${h.unanswered_outbound} unanswered` : h.status === 'critical' ? 'Critical' : 'Healthy'}
              {h.reason === 'opt_out_keyword' ? ' (sent an opt-out word)' : ''}
            </dd>
            {h.last_inbound_at && (
              <>
                <dt>Last wrote</dt>
                <dd>{listTime(h.last_inbound_at)}</dd>
              </>
            )}
          </>
        )}
      </dl>
      {h?.status === 'opted_out' && <div className={`${ui.notice} ${ui.noticeDanger}`}>This contact opted out. The composer asks before sending.</div>}
      {line.shared && (
        <div className={ui.notice}>
          {chat.binding_released_at
            ? "This contact's shared number was released."
            : chat.outbound_number
              ? `This contact sees ${formatHandle(chat.outbound_number)}.`
              : 'The next message gets a number.'}{' '}
          Quiet-hours overrides have no effect here, and replies are recorded only while a number serves the contact.
        </div>
      )}
      {chat.is_group && (
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Members</h3>
          <p className={`${ui.small} ${ui.muted}`} style={{ margin: 0 }}>
            iSnap does not send to group chats, and does not report renames, joins or leaves.
          </p>
          {participants === null ? (
            <span className={ui.muted}>Loading…</span>
          ) : participants.length === 0 ? (
            <span className={ui.muted}>No members recorded.</span>
          ) : (
            <ul className={styles.list}>
              {participants.map((p) => (
                <li key={p.handle}>{formatHandle(p.handle)}</li>
              ))}
            </ul>
          )}
        </section>
      )}
      {!chat.is_group && !chat.contact_handle.includes('@') && (
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>iMessage</h3>
          <LookupBadge key={chat.id} auto={false} handle={chat.contact_handle} lineId={line.id} noSmsLine={Boolean(line.byod && isImessageLine(line) && !capActive(line, 'sms_fallback'))} onResult={setLookup} />
          {lookup && <span className="visually-hidden">{String(lookup.imessage)}</span>}
        </section>
      )}
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Actions</h3>
        <div className={styles.formRow}>
          <button
            type="button"
            className={ui.button}
            onClick={() => {
              const since = stamp();
              void api.markUnread(chatId).then((c) => {
                upsertChats([c], since);
                setStatus('Marked unread here. Nothing is sent to the contact.');
              });
            }}
          >
            Mark unread
          </button>
          {live.app?.read_receipts === 'manual' && (
            <button
              type="button"
              className={ui.button}
              disabled={!receipts.allowed}
              title={receipts.reason}
              onClick={() => void api.open(chatId, true).then((r) => setStatus(r.marked ? (r.here_only ? 'Marked read here only.' : 'Read receipt sent.') : r.refused ? refusalSentence({ status: 422, code: r.refused, kind: 'api', trace_id: null, request_id: null, retry_after: null, issues: [] }) : 'Nothing to mark.'))}
            >
              {receipts.notes.length ? receipts.notes[0] : 'Send read receipt'}
            </button>
          )}
          <button type="button" className={ui.button} disabled={!cardGate.allowed} title={cardGate.reason} onClick={() => setShowCard((v) => !v)}>
            Share a contact card
          </button>
        </div>
        {!cardGate.allowed && <span className={`${ui.xs} ${ui.muted}`}>{cardGate.reason}</span>}
        {line.byod && <p className={`${ui.xs} ${ui.muted}`} style={{ margin: 0 }}>Opening Messages on the Mac can also send read receipts.</p>}
        {showCard && (
          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault();
              void shareCard();
            }}
          >
            <p className={`${ui.xs} ${ui.muted}`} style={{ margin: 0 }}>
              A card counts against the sending limits. It needs a first name and a phone number or an organization.
            </p>
            <input className={ui.input} placeholder="First name" required value={card.first_name} onChange={(e) => setCard((c) => ({ ...c, first_name: e.target.value, key: undefined }))} />
            <input className={ui.input} placeholder="Last name" value={card.last_name ?? ''} onChange={(e) => setCard((c) => ({ ...c, last_name: e.target.value, key: undefined }))} />
            <input className={ui.input} placeholder="Phone number" value={card.phone ?? ''} onChange={(e) => setCard((c) => ({ ...c, phone: e.target.value, key: undefined }))} />
            <input className={ui.input} placeholder="Organization" value={card.organization ?? ''} onChange={(e) => setCard((c) => ({ ...c, organization: e.target.value, key: undefined }))} />
            <button className={`${ui.button} ${ui.primary}`} type="submit">
              Send card
            </button>
          </form>
        )}
        {status && (
          <div className={ui.notice} role="status">
            {status}
          </div>
        )}
      </section>
    </div>
  );
}
