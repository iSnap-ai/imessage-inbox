'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { ChatView, MessageView, QuotaView, TapbackType } from '@/lib/view';
import { api, ApiFailure } from '@/client/api';
import { markChatRead, numbered, setThread, stamp, upsertChats, upsertMessages, useLive, type PendingSend } from '@/client/live';
import { chatName, formatHandle, lineLabel } from '@/client/format';
import { shown } from '@/client/text';
import { canSend } from '@/lib/gating';
import { receiptText } from '@/lib/copy/receipts';
import { dayLabel, clock } from '@/lib/copy/time';
import { isQuotaCode, PERMANENT_422, refusalSentence, retryAt, sendRecovery } from '@/lib/copy/errors';
import * as sends from '@/client/sends';
import { Bubble } from './Bubble';
import { Composer } from './Composer';
import { EmptyState } from './EmptyState';
import { IconBack, IconPanel } from './Icons';
import styles from './Thread.module.css';
import ui from './ui.module.css';

const RUN_MS = 5 * 60_000;

/**
 * The thread. Bottom-aligned, opens at the newest message, and glides to a
 * new message only when the reader is within 160 px of the end. Runs: same
 * sender, same day, same line, within 5 minutes. The receipt sits only under
 * the last outgoing message, hidden once the contact replies after it.
 */
export function Thread({ chatId, onOpenPanel }: { chatId: string; onOpenPanel: () => void }) {
  const live = useLive();
  const params = useSearchParams();
  const chat = live.chats[chatId];
  const line = live.lines.find((l) => l.id === chat?.line_id);
  const meta = live.threads[chatId];
  const [error, setError] = useState(false);
  const [refused, setRefused] = useState<Set<string>>(new Set());
  const [pendingReactions, setPendingReactions] = useState<Record<string, TapbackType | null>>({});
  const [replyTo, setReplyTo] = useState<MessageView | null>(null);
  const [restore, setRestore] = useState<{ text: string; n: number } | null>(null);
  const [details, setDetails] = useState<MessageView | null>(null);
  const [readNote, setReadNote] = useState<string | null>(null);
  const [zones, setZones] = useState<Record<string, string>>({});
  const scroller = useRef<HTMLDivElement>(null);
  const messagesBox = useRef<HTMLDivElement>(null);
  const nearEnd = useRef(true);
  const scrolledOnce = useRef<string | null>(null);
  /** The chat whose first open has answered: only then can a new message be read here. */
  const [openDone, setOpenDone] = useState<string | null>(null);
  const [visible, setVisible] = useState(true);
  const opened = useRef<string | null>(null);

  // Load the chat and its first page; reload on resync.
  const loadPage = useCallback(
    async (before: string | null) => {
      const req = numbered(`thread:${chatId}:${before ?? 'first'}`);
      try {
        if (!live.chats[chatId]) {
          const since = stamp();
          upsertChats([await api.chat(chatId)], since);
        }
        const since = stamp();
        const page = await api.thread(chatId, before);
        if (!req.isLatest()) return;
        upsertMessages(page.items, since);
        setThread(chatId, { hasMore: page.has_more, loaded: true });
        setError(false);
      } catch {
        if (req.isLatest()) setError(true);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chatId],
  );

  useEffect(() => {
    void loadPage(null);
  }, [loadPage, live.epoch]);

  // One open per chat visit. The server clears unread and, in `open`
  // mode, sends read receipts once (never on hover or preview). Its answer
  // sets the chat read here as well: the live patch saying so can arrive
  // before the channel is connected, or behind an older list answer.
  useEffect(() => {
    if (opened.current === chatId) return;
    opened.current = chatId;
    setOpenDone(null);
    nearEnd.current = true;
    setReplyTo(null);
    setReadNote(null);
    const since = stamp();
    void api
      .open(chatId)
      .then((r) => {
        markChatRead(chatId, since);
        if (r.refused) setRefused((s) => new Set([...s, r.refused!]));
        if (r.here_only) setReadNote('Marked read here only: no receipt reaches the contact on this line.');
      })
      .catch(() => undefined)
      .finally(() => setOpenDone(chatId));
  }, [chatId]);

  // A message that arrives while the thread is open and on screen is read
  // here: open the chat again (local unread to 0, and a read receipt in
  // `open` mode). A hidden tab waits until it is shown.
  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  const unreadNow = chat?.unread ?? 0;
  useEffect(() => {
    if (openDone !== chatId || unreadNow === 0 || !visible) return;
    const t = setTimeout(() => {
      const since = stamp();
      void api
        .open(chatId)
        .then((r) => {
          markChatRead(chatId, since);
          if (r.refused) setRefused((s) => new Set([...s, r.refused!]));
        })
        .catch(() => undefined);
    }, 300);
    return () => clearTimeout(t);
  }, [openDone, unreadNow, visible, chatId]);

  const messages = useMemo(
    () =>
      Object.values(live.messages)
        .filter((m) => m.chat_id === chatId && m.kind !== 'reaction')
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)),
    [live.messages, chatId],
  );
  const pending = useMemo(() => Object.values(live.pending).filter((p) => p.chatId === chatId), [live.pending, chatId]);

  // The recipient's time zone, when known, comes from the line queue (QueueItem.timezone).
  const heldCount = messages.filter((m) => m.status === 'scheduled').length;
  const heldLine = chat?.line_id;
  useEffect(() => {
    if (!heldLine || heldCount === 0) return;
    void api
      .lineQueue(heldLine, 'scheduled')
      .then((q) => setZones(Object.fromEntries(q.items.filter((i) => i.timezone).map((i) => [i.id, i.timezone!]))))
      .catch(() => undefined);
  }, [heldLine, heldCount]);
  const byId = live.messages;

  // Clear a pending reaction once the server's reactions say ours changed.
  useEffect(() => {
    setPendingReactions((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, type] of Object.entries(prev)) {
        const ours = byId[id]?.reactions.find((r) => r.direction === 'outbound');
        if ((type === null && !ours) || (type && ours?.type === type)) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [byId]);

  const typingNow = live.typing[chatId];
  // Scroll: open at the newest message; glide to a new one only when the
  // reader is near the end.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !nearEnd.current) return;
    const first = scrolledOnce.current !== chatId;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ top: el.scrollHeight, behavior: first || reduce ? 'auto' : 'smooth' });
    if (meta?.loaded) scrolledOnce.current = chatId;
  }, [messages.length, pending.length, meta?.loaded, typingNow, chatId]);

  const hasChat = Boolean(chat);
  // Images, players and notes change the height after the first paint, and
  // the scroller itself shrinks when the composer or a notice appears below
  // it: stay pinned to the newest message while the reader has not scrolled up.
  useEffect(() => {
    const box = messagesBox.current;
    const el = scroller.current;
    if (!box || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (nearEnd.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(box);
    ro.observe(el);
    return () => ro.disconnect();
  }, [chatId, hasChat]);

  if (!chat) {
    return error ? <EmptyState title="Couldn't load this conversation" action={{ label: 'Try again', onClick: () => void loadPage(null) }} /> : <EmptyState title="Loading…" />;
  }

  const lastOut = [...messages].reverse().find((m) => m.direction === 'outbound' && !m.system);
  const repliedAfter = lastOut ? messages.some((m) => m.direction === 'inbound' && m.created_at > lastOut.created_at) : true;
  const receipt = lastOut && !repliedAfter ? receiptText(lastOut) : null;
  const typing = live.typing[chatId];
  const sendGate = line ? canSend({ line, chat, refused }) : null;
  const back = `/inbox${params.toString() ? `?${params}` : ''}`;

  async function react(m: MessageView, type: TapbackType | null): Promise<string | null> {
    setPendingReactions((p) => ({ ...p, [m.id]: type }));
    try {
      if (type) await api.react(m.id, type);
      else await api.unreact(m.id);
      return null;
    } catch (err) {
      setPendingReactions((p) => {
        const next = { ...p };
        delete next[m.id];
        return next;
      });
      if (err instanceof ApiFailure) {
        if ((PERMANENT_422.reaction as readonly string[]).includes(err.error.code)) setRefused((s) => new Set([...s, err.error.code]));
        return refusalSentence(err.error);
      }
      return 'Not sent.';
    }
  }

  function sendAgain(m: MessageView) {
    // A new message with a new key: iSnap never resends a failed message.
    void sends.send({
      chatId,
      lineId: chat!.line_id,
      to: chat!.contact_handle,
      body: m.body ?? '',
      attachmentIds: [],
      attachmentNames: [],
      replyTo: null,
      options: {},
    });
  }

  let lastDay = '';
  let prev: MessageView | null = null;
  const rows: React.ReactNode[] = [];
  messages.forEach((m, i) => {
    const day = new Date(m.created_at).toDateString();
    if (day !== lastDay) {
      rows.push(<div key={`d-${m.id}`} className={styles.dayLine}>{dayLabel(m.created_at)}</div>);
      lastDay = day;
    } else if (prev && Date.parse(m.created_at) - Date.parse(prev.created_at) > RUN_MS) {
      rows.push(<div key={`t-${m.id}`} className={styles.timeLine}>{clock(m.created_at)}</div>);
    }
    const next = messages[i + 1];
    const sameRun = (a: MessageView, b: MessageView | undefined) =>
      Boolean(b && b.direction === a.direction && b.from === a.from && b.line_id === a.line_id && new Date(b.created_at).toDateString() === new Date(a.created_at).toDateString() && Date.parse(b.created_at) - Date.parse(a.created_at) <= RUN_MS && !b.system);
    rows.push(
      <Bubble
        key={m.id}
        m={m}
        chat={chat}
        line={line}
        parent={m.reply_to_message_id ? (byId[m.reply_to_message_id] ?? null) : undefined}
        runEnd={!sameRun(m, next)}
        showSender={chat.is_group && m.direction === 'inbound' && !(prev && sameRun(prev, m))}
        earlierPending={m.status === 'scheduled' && messages.some((x) => x.direction === 'outbound' && x.created_at < m.created_at && (x.status === 'queued' || x.status === 'scheduled'))}
        pendingReaction={m.id in pendingReactions ? pendingReactions[m.id] : undefined}
        refused={refused}
        timezone={zones[m.id] ?? null}
        onReply={setReplyTo}
        onDetails={setDetails}
        onRestore={(text) => setRestore({ text, n: Date.now() })}
        onReact={react}
        onSendAgain={sendAgain}
      />,
    );
    if (m === lastOut && receipt) {
      rows.push(
        <div key="receipt" className={styles.receipt} style={{ alignSelf: 'flex-end' }} aria-live="polite" data-receipt>
          {receipt}
        </div>,
      );
    }
    prev = m;
  });

  return (
    <>
      <header className={styles.head}>
        <Link href={back} className={`${ui.icon} ${styles.back}`} aria-label="Back to conversations">
          <IconBack />
        </Link>
        <div className={styles.headMain}>
          <h2 className={styles.headName}>{chatName(chat)}</h2>
          <div className={styles.headMeta}>
            {chat.contact_name && <span>{formatHandle(chat.contact_handle)}</span>}
            {line && <span>on {lineLabel(line)}</span>}
            {chat.last_service && <span className={ui.chip}>{chat.last_service}</span>}
            {line?.shared && (
              <span>
                {chat.binding_released_at
                  ? 'Number released: the next message gets a number'
                  : chat.outbound_number
                    ? `via ${formatHandle(chat.outbound_number)}`
                    : 'The next message gets a number'}
              </span>
            )}
            {chat.is_group && <span>Group · {chat.member_count ?? '?'}</span>}
          </div>
        </div>
        <button type="button" className={ui.icon} aria-label="Contact details" onClick={onOpenPanel}>
          <IconPanel />
        </button>
      </header>
      <div
        className={styles.scroller}
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
        }}
      >
        <div className={styles.messages} aria-label="Messages" ref={messagesBox}>
          {meta?.hasMore && (
            <button type="button" className={`${ui.button} ${styles.loadEarlier}`} onClick={() => void loadPage(messages[0]?.created_at ?? null)}>
              Load earlier messages
            </button>
          )}
          {error && <div className={`${ui.notice} ${ui.noticeDanger}`}>Couldn&apos;t load the messages. <button type="button" className={ui.link} onClick={() => void loadPage(null)}>Try again</button></div>}
          {rows}
          {pending.map((p) => (
            <PendingBubble key={p.key} p={p} onEdit={(text) => setRestore({ text, n: Date.now() })} />
          ))}
          {typing && (
            <div className={styles.typing} role="status" aria-label="Typing">
              <span />
              <span />
              <span />
            </div>
          )}
          {readNote && <div className={`${styles.note}`} style={{ alignSelf: 'center' }}>{readNote}</div>}
        </div>
      </div>
      {line && sendGate && !sendGate.allowed ? (
        <div className={styles.readOnly} role="note" data-read-only>
          {sendGate.reason}
        </div>
      ) : (
        line && <Composer chat={chat} line={line} gateNotes={sendGate?.notes ?? []} replyTo={replyTo} onClearReply={() => setReplyTo(null)} restore={restore} refused={refused} onRefused={(c) => setRefused((s) => new Set([...s, c]))} />
      )}
      {details && <Details m={details} chat={chat} onClose={() => setDetails(null)} />}
    </>
  );
}

/** An optimistic bubble: "sending", or failed with Try again (same key) or Edit and Discard. */
export function PendingBubble({ p, onEdit }: { p: PendingSend; onEdit: (text: string) => void }) {
  const [quota, setQuota] = useState<QuotaView | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (p.state !== 'failed') return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [p.state]);
  // The 24-hour quota codes take their time from lines.quota *_frees_at, not retryAfter.
  useEffect(() => {
    if (p.error && isQuotaCode(p.error.code)) void api.lineQuota(p.lineId).then(setQuota).catch(() => undefined);
  }, [p.error, p.lineId]);
  const err = p.error;
  const recovery = err ? sendRecovery(err) : null;
  const when = err ? retryAt(err, quota) : null;
  const waiting = when ? when.at > now : false;
  return (
    <div className={`${styles.row} ${styles.out} ${styles.runEnd}`} data-pending={p.state}>
      <div className={`${styles.bubble} ${p.state === 'sending' ? styles.sending : styles.failedBubble}`}>
        {p.attachmentNames.length > 0 && <div className={styles.fileMeta}>{p.attachmentNames.map(shown).join(', ')}</div>}
        {shown(p.body)}
      </div>
      {p.state === 'sending' ? (
        <div className={styles.noteStack}>Sending…</div>
      ) : (
        err && (
          <div className={styles.failBox} role="alert">
            <span>{refusalSentence(err, { quota })}</span>
            <span className={styles.actionsRow}>
              {recovery === 'retry_same_key' && (
                <button type="button" className={`${ui.button} ${ui.primary}`} disabled={waiting} onClick={() => void sends.retry(p.key)}>
                  {waiting && when ? `Try again at ${clock(new Date(when.at))}` : 'Try again'}
                </button>
              )}
              <button type="button" className={ui.button} onClick={() => onEdit(sends.edit(p.key))}>
                Edit
              </button>
              <button type="button" className={ui.button} onClick={() => sends.discard(p.key)}>
                Discard
              </button>
              {(err.trace_id || err.request_id) && (
                <button type="button" className={ui.button} onClick={() => void navigator.clipboard?.writeText(`code: ${err.code}\ntrace_id: ${err.trace_id}\nrequest_id: ${err.request_id}`)}>
                  Copy details
                </button>
              )}
            </span>
          </div>
        )
      )}
    </div>
  );
}

/** Message details: exact times, service, status, error_message (shown only here), line, from and to, metadata. */
function Details({ m, chat, onClose }: { m: MessageView; chat: ChatView; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const rows: [string, string | null][] = [
    ['Status', m.status],
    ['Service', m.service ?? 'Not known yet'],
    ['From', formatHandle(m.from)],
    ['To', formatHandle(m.to)],
    ['Created', m.created_at],
    ['Queued', m.queued_at],
    ['Scheduled for', m.scheduled_for],
    ['Hold reason', m.schedule_reason],
    ['Sent', m.sent_at],
    ['Delivered', m.delivered_at],
    ['Read', m.read_at],
    ['Failed', m.failed_at],
    ['Cancelled', m.cancelled_at],
    ['Error code', m.error_code],
    ['Error message', m.error_message],
    ['Fallback', m.fallback ? `${m.fallback.service} at ${m.fallback.at ?? '?'}` : null],
    ['Queue', m.queue_info ? `position ${m.queue_info.queue_position}, ${m.queue_info.is_new_contact ? 'new contact' : 'known contact'}${m.queue_info.daily_slot_of ? `, slot ${m.queue_info.daily_slot_of}` : ''}` : null],
    ['Typing before send', m.direction === 'outbound' ? (m.use_typing_indicator ? 'Yes' : 'No') : null],
    ['Reply lane', m.reply_lane ? 'Yes' : null],
    ['Priority', m.priority ? 'Yes' : null],
    ['Cancels if they reply', m.cancel_on_reply ? 'Yes' : null],
    ['Saved in Contacts', m.sender_in_contacts === null ? null : m.sender_in_contacts ? 'Yes' : 'No'],
    ['Metadata', m.inbox_send_id ? `inbox_send_id: ${m.inbox_send_id}` : null],
    ['Message id', m.id],
    ['Chat id', chat.id],
    ['Line id', m.line_id],
  ];
  return (
    <dialog ref={ref} className={`${ui.dialog} ${styles.details}`} onClose={onClose} aria-label="Message details">
      <h3 style={{ marginTop: 0 }}>Message details</h3>
      <dl>
        {rows
          .filter(([, v]) => v !== null && v !== undefined)
          .map(([k, v]) => (
            <div key={k} style={{ display: 'contents' }}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      <form method="dialog" style={{ marginTop: 16, textAlign: 'right' }}>
        <button className={ui.button}>Close</button>
      </form>
    </dialog>
  );
}
