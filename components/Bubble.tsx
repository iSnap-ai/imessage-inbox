'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ChatView, LineView, MessageView, TapbackType } from '@/lib/view';
import { hasFeature, TAPBACKS } from '@/lib/view';
import { canReact, canRemoveReaction, canReply } from '@/lib/gating';
import { holdNote } from '@/lib/copy/holds';
import { ASK_SEND_AGAIN, failureCopy, NO_SMS_NOTE } from '@/lib/copy/failures';
import { fallbackNote, queueNote } from '@/lib/copy/receipts';
import { refusalSentence } from '@/lib/copy/errors';
import { fromNow } from '@/lib/copy/time';
import { api, ApiFailure } from '@/client/api';
import { stamp, upsertMessages, useLive } from '@/client/live';
import { useNow } from '@/client/useNow';
import { bytes, formatHandle } from '@/client/format';
import { IconAlert, IconFile, IconMore } from './Icons';
import styles from './Thread.module.css';
import ui from './ui.module.css';

export const TAPBACK_LABEL: Record<string, { glyph: string; name: string }> = {
  love: { glyph: '♥', name: 'Love' },
  like: { glyph: '👍', name: 'Like' },
  dislike: { glyph: '👎', name: 'Dislike' },
  laugh: { glyph: 'Ha', name: 'Laugh' },
  emphasize: { glyph: '!!', name: 'Emphasize' },
  question: { glyph: '?', name: 'Question' },
};

export interface BubbleProps {
  m: MessageView;
  chat: ChatView;
  line: LineView | undefined;
  parent: MessageView | null | undefined;
  runEnd: boolean;
  showSender: boolean;
  earlierPending: boolean;
  pendingReaction: TapbackType | null | undefined;
  refused: ReadonlySet<string>;
  /** The recipient's time zone, when the line queue gave it. */
  timezone?: string | null;
  onReply: (m: MessageView) => void;
  onDetails: (m: MessageView) => void;
  onRestore: (body: string) => void;
  onReact: (m: MessageView, type: TapbackType | null) => Promise<string | null>;
  onSendAgain: (m: MessageView) => void;
}

/** One message (spec §5.0 thread, C4, C6, C7, C8, I4, I6, I15). Text is always rendered as text. */
export function Bubble(props: BubbleProps) {
  const { m, chat, line, parent, runEnd, showSender } = props;
  const [menu, setMenu] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (m.system) {
    return (
      <div className={styles.system} role="note" data-message-id={m.id}>
        {m.body}
      </div>
    );
  }

  const out = m.direction === 'outbound';
  const tone = out ? (m.service === 'iMessage' ? styles.imessage : m.service ? styles.sms : '') : '';
  const held = out && m.status === 'scheduled';
  const classes = [styles.bubble, tone, runEnd ? (out ? styles.tailOut : styles.tailIn) : '', held ? styles.held : '', m.status === 'failed' ? styles.failedBubble : ''].join(' ');
  const ours = m.reactions.find((r) => r.direction === 'outbound');
  const closeMenu = () => {
    setMenu(false);
    menuButton.current?.focus(); // focus returns to the control that opened the menu
  };

  return (
    <div
      className={`${styles.row} ${out ? styles.out : styles.in} ${runEnd ? styles.runEnd : ''}`}
      data-message-id={m.id}
      data-status={m.status}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu(true);
      }}
      onPointerDown={(e) => {
        if (e.pointerType === 'touch') press.current = setTimeout(() => setMenu(true), 500); // long press
      }}
      onPointerUp={() => press.current && clearTimeout(press.current)}
      onPointerLeave={() => press.current && clearTimeout(press.current)}
    >
      {showSender && <div className={styles.sender}>{m.sender_name ?? formatHandle(m.from)}</div>}
      <div className={styles.bubbleLine}>
        <div className={classes}>
          {m.reply_to_message_id && <Quote parent={parent} />}
          {m.attachments.length > 0 && <Files m={m} />}
          {m.content_retained === false ? (
            <span className={styles.removed}>Content removed by this line&apos;s retention setting</span>
          ) : (
            m.body && <Text text={m.body} />
          )}
          {(m.reactions.length > 0 || props.pendingReaction !== undefined) && <Stickers m={m} pending={props.pendingReaction} />}
        </div>
        <button ref={menuButton} type="button" className={`${ui.icon} ${styles.menuButton}`} aria-label="Message actions" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
          <IconMore size={16} />
        </button>
      </div>
      {menu && <Menu {...props} ours={ours?.type as TapbackType | undefined} close={closeMenu} opener={menuButton} />}
      {m.effect && <div className={styles.note}>sent with {m.effect.name.replace('_', ' ')}</div>}
      <Notes {...props} line={line} chat={chat} />
    </div>
  );
}

function Quote({ parent }: { parent: MessageView | null | undefined }) {
  // reply_to_message_id becomes null after retention; a parent we never stored shows this.
  return <span className={styles.quote}>{parent?.body ?? (parent ? 'A file' : 'Original message no longer available')}</span>;
}

/** Links only for http, https, mailto and tel, parsed with URL. */
function Text({ text }: { text: string }) {
  const parts = text.split(/((?:https?:\/\/|mailto:|tel:)[^\s<>"']+)/g);
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return part;
        const clean = part.replace(/[.,!?)]+$/, '');
        const trailing = part.slice(clean.length);
        try {
          const url = new URL(clean);
          if (!['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol)) return part;
          return (
            <span key={i}>
              <a href={url.href} target="_blank" rel="noopener noreferrer nofollow">
                {clean}
              </a>
              {trailing}
            </span>
          );
        } catch {
          return part;
        }
      })}
    </>
  );
}

/** C11 display: images, audio and video inline from /api/files; everything else downloads. Up to 20 files inbound. */
function Files({ m }: { m: MessageView }) {
  const now = useNow(60_000);
  const { app } = useLive();
  const archived = hasFeature(app, 'archive') && Boolean(app?.archive_attachments);
  return (
    <div className={styles.files}>
      {m.attachments.map((a) => {
        const href = `/api/files/${a.id}`;
        // Files expire 72 h after iSnap records them (410 attachment_expired), unless this inbox archived them.
        if (a.expires_at && Date.parse(a.expires_at) < now && !archived) {
          return (
            <span key={a.id} className={styles.fileLink}>
              <IconFile />
              <span>
                {a.filename}
                <br />
                <span className={styles.fileMeta}>File no longer available</span>
              </span>
            </span>
          );
        }
        const expiry = m.direction === 'inbound' && a.expires_at ? `File expires ${fromNow(a.expires_at)}` : null;
        const voice = m.kind === 'voice' || a.content_type.startsWith('audio/');
        if (a.content_type.startsWith('image/') && !a.content_type.includes('heic') && !a.content_type.includes('svg')) {
          return (
            <a key={a.id} href={href} target="_blank" rel="noopener noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element -- streamed through the app, never optimized */}
              <img className={styles.image} src={href} alt={a.filename} loading="lazy" />
              {expiry && <span className={styles.fileMeta}>{expiry}</span>}
            </a>
          );
        }
        if (voice) {
          // audio/x-caf plays natively in Safari only, so a download link is always offered.
          return (
            <div key={a.id}>
              <audio className={styles.audio} controls preload="none" src={href} aria-label="Voice note" />
              <a className={styles.fileMeta} href={href} download={a.filename}>
                Download voice note{a.duration_ms ? ` (${Math.round(a.duration_ms / 1000)} s)` : ''}
              </a>
              {expiry && <div className={styles.fileMeta}>{expiry}</div>}
            </div>
          );
        }
        if (a.content_type.startsWith('video/')) {
          return (
            <div key={a.id}>
              <video className={styles.image} controls preload="none" src={href} />
              <a className={styles.fileMeta} href={href} download={a.filename}>Download</a>
            </div>
          );
        }
        return (
          <a key={a.id} className={styles.fileLink} href={href} download={a.filename}>
            <IconFile />
            <span>
              <span>{a.filename}</span>
              <br />
              <span className={styles.fileMeta}>
                {bytes(a.size_bytes)}
                {expiry ? ` · ${expiry}` : ''}
              </span>
            </span>
          </a>
        );
      })}
    </div>
  );
}

/** Reaction stickers on the bubble corner. `custom` shows its emoji, or "Reacted". */
function Stickers({ m, pending }: { m: MessageView; pending: TapbackType | null | undefined }) {
  const shown = m.reactions.filter((r) => !(pending !== undefined && r.direction === 'outbound'));
  return (
    <span className={styles.reactions}>
      {shown.map((r, i) => (
        <span key={i} className={styles.sticker} title={`${r.direction === 'outbound' ? 'You' : 'Contact'}: ${TAPBACK_LABEL[r.type]?.name ?? 'Reacted'}`}>
          {r.type === 'custom' ? (r.emoji ?? 'Reacted') : TAPBACK_LABEL[r.type]?.glyph}
        </span>
      ))}
      {pending && (
        <span className={`${styles.sticker} ${styles.stickerPending}`} title="Reaction requested">
          {TAPBACK_LABEL[pending]?.glyph}
        </span>
      )}
    </span>
  );
}

function Menu(props: BubbleProps & { ours: TapbackType | undefined; close: () => void; opener: React.RefObject<HTMLButtonElement | null> }) {
  const { m, chat, line, close, ours, opener } = props;
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const ctx = line ? { line, chat, refused: props.refused } : null;
  const add = ctx ? canReact(ctx, m) : { allowed: false, reason: 'Loading the line.', notes: [] };
  const remove = ctx ? canRemoveReaction(ctx, m) : add;
  const reply = ctx ? canReply(ctx) : add;

  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      const n = Number(e.key);
      if (n >= 1 && n <= 6 && add.allowed) void react(TAPBACKS[n - 1]!); // keys 1–6
    };
    // Outside the menu (and outside the button that toggles it) closes it.
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !opener.current?.contains(t)) close();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  });

  async function react(type: TapbackType | null) {
    const err = await props.onReact(m, type);
    if (err) setError(err);
    else close();
  }

  return (
    <div className={styles.menu} role="menu" aria-label="Message actions" ref={ref}>
      <div className={styles.tapbacks} role="group" aria-label="React">
        {TAPBACKS.map((t, i) => (
          <button key={t} type="button" role="menuitemcheckbox" className={styles.tapback} aria-label={`${TAPBACK_LABEL[t]!.name} (${i + 1})`} aria-checked={ours === t} disabled={!add.allowed} onClick={() => void react(t)}>
            {TAPBACK_LABEL[t]!.glyph}
          </button>
        ))}
      </div>
      {!add.allowed && <div className={styles.menuReason}>{add.reason}</div>}
      {ours && (
        <button type="button" role="menuitem" className={styles.menuItem} disabled={!remove.allowed} onClick={() => void react(null)}>
          Remove reaction
        </button>
      )}
      {ours && !remove.allowed && <div className={styles.menuReason}>{remove.reason}</div>}
      <button type="button" role="menuitem" className={styles.menuItem} disabled={!reply.allowed} onClick={() => (props.onReply(m), close())}>
        Reply
      </button>
      {!reply.allowed && <div className={styles.menuReason}>{reply.reason}</div>}
      {reply.allowed && reply.notes.map((n) => <div key={n} className={styles.menuReason}>{n}</div>)}
      <button type="button" role="menuitem" className={styles.menuItem} onClick={() => (props.onDetails(m), close())}>
        Details
      </button>
      {m.body && (
        <button type="button" role="menuitem" className={styles.menuItem} onClick={() => void navigator.clipboard?.writeText(m.body ?? '').then(close)}>
          Copy text
        </button>
      )}
      {error && <div className={styles.menuReason} role="alert">{error}</div>}
    </div>
  );
}

/** The notes under a bubble: 202 queue note, hold (C7), failure (C8), fallback (C6). */
function Notes(props: BubbleProps) {
  const { m, line } = props;
  const out = m.direction === 'outbound';
  const fallback = fallbackNote(m);
  if (!out) return null;
  return (
    <>
      {m.status === 'queued' && m.queue_info && <div className={styles.noteStack}>{queueNote(m.queue_info)}</div>}
      {m.status === 'scheduled' && <HoldNote {...props} />}
      {m.status === 'failed' && <FailureNote m={m} line={line} onSendAgain={props.onSendAgain} />}
      {m.status === 'cancelled' && <div className={styles.noteStack}>Cancelled</div>}
      {fallback && <div className={styles.noteStack}>{fallback}</div>}
    </>
  );
}

function HoldNote({ m, earlierPending, onRestore, timezone }: BubbleProps) {
  const note = holdNote(m, { earlierPending, timezone });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      const since = stamp();
      const cancelled = await api.cancel(m.id);
      upsertMessages([cancelled], since);
      if (m.body) onRestore(m.body); // the words return to the composer
    } catch (err) {
      setError(err instanceof ApiFailure ? refusalSentence(err.error) : 'It already left.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={styles.noteStack} data-hold-note>
      <span>{note.sentence}</span>
      {note.detail && <span>{note.detail}</span>}
      <span>{note.leaves}</span>
      {note.warnings.map((w) => (
        <span key={w} className={styles.warn}>
          {w}
        </span>
      ))}
      <span>
        <button type="button" className={`${ui.button}`} onClick={() => void cancel()} disabled={busy}>
          Cancel
        </button>
      </span>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

function FailureNote({ m, line, onSendAgain }: { m: MessageView; line: LineView | undefined; onSendAgain: (m: MessageView) => void }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const copy = failureCopy(m.error_code);
  const noSms = line?.byod && line.runtime_capabilities?.sms_fallback && line.runtime_capabilities.sms_fallback !== 'active';
  const details = `error_code: ${m.error_code ?? 'null'}\nmessage: ${m.id}`;
  return (
    <div className={styles.noteStack}>
      <button type="button" className={styles.fail} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <IconAlert /> Not delivered
      </button>
      {open && (
        <div className={styles.failBox} role="region" aria-label="Why it was not delivered">
          <span>{copy.sentence}</span>
          {noSms && <span>{NO_SMS_NOTE}</span>}
          {asking ? (
            <span className={styles.actionsRow}>
              <span>{ASK_SEND_AGAIN}</span>
              <button type="button" className={`${ui.button} ${ui.primary}`} onClick={() => (setAsking(false), onSendAgain(m))}>
                Send again
              </button>
              <button type="button" className={ui.button} onClick={() => setAsking(false)}>
                Keep
              </button>
            </span>
          ) : (
            <span className={styles.actionsRow}>
              {copy.sendAgain !== 'no' && (
                <button type="button" className={`${ui.button} ${ui.primary}`} onClick={() => (copy.sendAgain === 'ask' ? setAsking(true) : onSendAgain(m))}>
                  Send again
                </button>
              )}
              <button type="button" className={ui.button} onClick={() => void navigator.clipboard?.writeText(details)}>
                Copy details
              </button>
              {copy.lineLink && line && (
                <Link className={ui.button} href={`/lines/${line.id}`}>
                  Line health
                </Link>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
