'use client';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type { LineView, LookupView } from '@/lib/view';
import { useLive } from '@/client/live';
import { saveDraft } from '@/client/drafts';
import { lineLabel } from '@/client/format';
import { canStartConversation, capActive, isImessageLine } from '@/lib/gating';
import { SEND_WARNINGS } from '@/lib/copy/receipts';
import { Composer } from './Composer';
import { PendingBubble } from './Thread';
import { useNow } from '@/client/useNow';
import { LookupBadge } from './LookupBadge';
import { IconBack } from './Icons';
import styles from './Panel.module.css';
import thread from './Thread.module.css';
import ui from './ui.module.css';

/** A rough E.164 for US-style input, enough to find an existing chat. The server normalizes for real. */
function quickE164(input: string): string | null {
  const t = input.trim();
  if (!t || t.includes('@')) return null;
  const digits = t.replace(/[^\d]/g, '');
  if (t.startsWith('+')) return digits.length >= 8 ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

/**
 * C10: a draft thread in the thread pane, not a dialog. "From" lists the lines
 * that pass the New conversation gate; others show their reason. An existing
 * chat for (line, number) opens with the words kept.
 */
export function NewConversation({ defaultLine }: { defaultLine: string | null }) {
  const live = useLive();
  const router = useRouter();
  const [lineId, setLineId] = useState<string>(defaultLine ?? '');
  const [to, setTo] = useState('');
  const [lookupFor, setLookupFor] = useState<{ handle: string; result: LookupView | null } | null>(null);
  const now = useNow();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [restore, setRestore] = useState<{ text: string; n: number } | null>(null);

  const line: LineView | undefined = live.lines.find((l) => l.id === lineId) ?? live.lines.find((l) => canStartConversation({ line: l, chat: null }).allowed);

  const isEmail = to.includes('@');
  const e164 = quickE164(to);
  const lookup = lookupFor && lookupFor.handle === e164 ? lookupFor.result : null;
  const existing = useMemo(() => (line && e164 ? Object.values(live.chats).find((c) => c.line_id === line.id && !c.is_group && c.contact_handle === e164) : undefined), [live.chats, line, e164]);
  const gate = line ? canStartConversation({ line, chat: null, to: e164 ?? to, lookup }) : null;
  const noSmsLine = Boolean(line?.byod && isImessageLine(line) && !capActive(line, 'sms_fallback'));
  // Known contact: the existing chat's health.last_inbound_at is within 30 days. Otherwise say nothing.
  const lastIn = existing?.health?.last_inbound_at;
  const known = lastIn && now - Date.parse(lastIn) < 30 * 24 * 3600_000;

  // After the first send, wait for the chat to appear (the 202 has no chat_id), then open it.
  useEffect(() => {
    if (!sentTo || !line) return;
    const chat = Object.values(live.chats).find((c) => c.line_id === line.id && c.contact_handle === sentTo);
    if (chat) router.replace(`/inbox/${chat.id}`);
  }, [live.chats, sentTo, line, router]);

  const pending = Object.values(live.pending).filter((p) => line && e164 && p.chatId === `new:${line.id}:${e164}`);

  return (
    <div className={styles.draft}>
      <div className={styles.draftHead}>
        <div className={styles.headRow}>
          <Link href={`/inbox${defaultLine ? `?line=${defaultLine}` : ''}`} className={`${ui.icon} ${thread.back}`} aria-label="Back to conversations">
            <IconBack />
          </Link>
          <h2 className={styles.title} style={{ flex: 1 }}>New conversation</h2>
        </div>
        <label className={styles.field}>
          From
          <select className={ui.input} value={line?.id ?? ''} onChange={(e) => setLineId(e.target.value)}>
            {live.lines.map((l) => {
              const g = canStartConversation({ line: l, chat: null });
              return (
                <option key={l.id} value={l.id} disabled={!g.allowed}>
                  {lineLabel(l)}
                  {g.allowed ? '' : ` (${g.reason})`}
                </option>
              );
            })}
          </select>
        </label>
        <label className={styles.field}>
          To
          <input className={ui.input} type="tel" inputMode="tel" autoComplete="off" placeholder="Phone number" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        {isEmail && <div className={`${ui.notice} ${ui.noticeWarning}`}>iSnap can only send to phone numbers.</div>}
        {line && e164 && (
          <div className={styles.formRow}>
            <LookupBadge key={`${line.id}:${e164}`} handle={e164} lineId={line.id} noSmsLine={noSmsLine} onResult={(result) => setLookupFor({ handle: e164, result })} />
            {known && <span className={`${ui.chip} ${ui.chipInfo}`}>Known contact: wrote in the last 30 days</span>}
          </div>
        )}
        {existing && line && (
          <div className={ui.notice}>
            You already have a conversation with this number on this line.{' '}
            <button
              type="button"
              className={ui.link}
              onClick={() => {
                router.push(`/inbox/${existing.id}`);
              }}
            >
              Open it
            </button>
          </div>
        )}
        {gate && !gate.allowed && <div className={`${ui.notice} ${ui.noticeDanger}`}>{gate.reason}</div>}
      </div>
      <div className={styles.draftBody}>
        <p className={`${ui.muted} ${ui.small}`} style={{ margin: 0 }}>
          {SEND_WARNINGS.realPerson} No typing indicator shows before a first message to a new contact.
        </p>
        <div className={thread.messages} style={{ padding: 0 }}>
          {pending.map((p) => (
            <PendingBubble key={p.key} p={p} onEdit={(text) => setRestore({ text, n: Date.now() })} />
          ))}
        </div>
        {sentTo && <p className={ui.muted}>Sent. The conversation opens when iSnap reports it.</p>}
      </div>
      {line && gate?.allowed && e164 && !existing && (
        <Composer
          chat={null}
          to={e164}
          line={line}
          gateNotes={gate.notes}
          restore={restore}
          onSent={(r) => {
            if (r?.chatId) router.replace(`/inbox/${r.chatId}`);
            else if (r) setSentTo(e164);
          }}
        />
      )}
      {existing && <ExistingRedirect chatId={existing.id} draftFrom={line ? `new:${line.id}` : null} />}
    </div>
  );
}

/** Opening the existing chat keeps the words typed so far. */
function ExistingRedirect({ chatId, draftFrom }: { chatId: string; draftFrom: string | null }) {
  const router = useRouter();
  useEffect(() => {
    try {
      const words = draftFrom ? localStorage.getItem(`inbox:draft:${draftFrom}`) : null;
      if (words) saveDraft(chatId, words);
    } catch {
      // ignore
    }
    router.replace(`/inbox/${chatId}`);
  }, [chatId, draftFrom, router]);
  return null;
}
