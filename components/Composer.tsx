'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatView, Effect, LineView, MessageView } from '@/lib/view';
import { api, ApiFailure, type ApiError } from '@/client/api';
import { useLive } from '@/client/live';
import { loadDraft, saveDraft } from '@/client/drafts';
import * as sends from '@/client/sends';
import { canAttach, canRecordVoice, canReply, canType, canUseEffect } from '@/lib/gating';
import { composerPlaceholder } from '@/lib/copy/receipts';
import { PERMANENT_422, refusalSentence } from '@/lib/copy/errors';
import { chatName } from '@/client/format';
import { shown } from '@/client/text';
import { AttachmentChip, type Upload } from './AttachmentChip';
import { QuotaMeter } from './QuotaMeter';
import { IconAttach, IconClose, IconMic, IconSend, IconSparkle } from './Icons';
import styles from './Composer.module.css';
import ui from './ui.module.css';

const LIMIT = 5000;
const COUNTER_FROM = 4500;
const EFFECTS: { label: string; effect: Effect }[] = [
  ...(['slam', 'loud', 'gentle', 'invisible'] as const).map((name) => ({ label: `Bubble: ${name}`, effect: { type: 'bubble' as const, name } })),
  ...(['confetti', 'balloons', 'love', 'lasers', 'fireworks', 'celebration', 'shooting_star', 'echo', 'spotlight'] as const).map((name) => ({
    label: `Screen: ${name.replace('_', ' ')}`,
    effect: { type: 'screen' as const, name },
  })),
];

/** What the server answers to a file over max_upload_bytes (P-33). */
const fileTooLarge: ApiError = { status: 413, code: 'file_too_large', kind: 'app', trace_id: null, request_id: null, retry_after: null, issues: [] };

export type ComposerTarget = { chat: ChatView } | { chat: null; to: string };

/**
 * Compose and send. Enter sends; Shift+Enter or Option+Enter adds a line;
 * on touch keyboards Enter adds a line; an Enter that ends an IME composition
 * never sends; a held Enter sends once. The field grows to 5 lines. The draft
 * is kept per chat. Every control that does not apply shows its reason.
 */
export function Composer({
  chat,
  to,
  line,
  gateNotes,
  replyTo,
  onClearReply,
  restore,
  refused,
  onRefused,
  onSent,
}: {
  chat: ChatView | null;
  to?: string;
  line: LineView;
  gateNotes: string[];
  replyTo?: MessageView | null;
  onClearReply?: () => void;
  restore?: { text: string; n: number } | null;
  refused?: ReadonlySet<string>;
  onRefused?: (code: string) => void;
  onSent?: (r: { messageId: string; chatId: string | null } | null) => void;
}) {
  const { app } = useLive();
  const draftKey = chat ? chat.id : `new:${line.id}`;
  const [text, setText] = useState('');
  const [saved, setSaved] = useState(false);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [effect, setEffect] = useState<Effect | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [options, setOptions] = useState<{ use_typing_indicator?: boolean; ignore_quiet_hours?: boolean; priority?: boolean; cancel_on_reply?: boolean; contact_origin?: 'inbound' | 'opted_in' | 'cold' }>({});
  const [recording, setRecording] = useState<MediaRecorder | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const inFlight = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const typingSent = useRef(0);
  const typingOn = useRef(false);
  /** Typing indicators follow the person's own keystrokes only: never a restored draft or the words of a cancelled message. */
  const userTyped = useRef(false);

  const ctx = { line, chat, to, refused, trialKey: app?.key_kind === 'trial' };
  const typingGate = chat ? canType(ctx) : { allowed: false, notes: [], reason: 'No typing indicator before a first message.' };
  const attachGate = canAttach(ctx);
  const voiceGate = canRecordVoice(ctx);
  const hasFile = uploads.length > 0;
  const effectGate = canUseEffect(ctx, { body: text, hasAttachment: hasFile });
  const replyGate = replyTo ? canReply(ctx) : null;

  // Draft per chat.
  useEffect(() => {
    userTyped.current = false;
    setText(loadDraft(draftKey));
    setUploads([]);
    setEffect(null);
  }, [draftKey]);
  useEffect(() => {
    if (restore) {
      userTyped.current = false;
      setText(restore.text);
      field.current?.focus();
    }
  }, [restore]);
  useEffect(() => {
    const t = setTimeout(() => {
      saveDraft(draftKey, text);
      setSaved(Boolean(text));
    }, 400);
    return () => clearTimeout(t);
  }, [text, draftKey]);

  // Grow to 5 lines.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text]);

  // Outgoing typing: start when the field becomes non-empty, refresh every 10 s while focused, stop when it empties, on send and on close.
  const stopTyping = useCallback(() => {
    if (!chat || !typingOn.current) return;
    typingOn.current = false;
    void api.typing(chat.id, false).catch(() => undefined);
  }, [chat]);
  useEffect(() => {
    if (!chat || !typingGate.allowed) return;
    if (!text.trim()) {
      stopTyping();
      return;
    }
    const tick = () => {
      if (!userTyped.current || document.activeElement !== field.current || Date.now() - typingSent.current < 10_000) return;
      typingSent.current = Date.now();
      typingOn.current = true;
      void api.typing(chat.id, true).catch((err) => {
        if (err instanceof ApiFailure && (PERMANENT_422.typing as readonly string[]).includes(err.error.code)) onRefused?.(err.error.code);
      });
    };
    tick();
    const t = setInterval(tick, 10_000);
    return () => clearInterval(t);
  }, [text, chat, typingGate.allowed, stopTyping, onRefused]);
  useEffect(() => () => stopTyping(), [stopTyping]);

  const ready = uploads.every((u) => u.status === 'ready' && u.attachmentId);
  const over = text.length > LIMIT;
  const canSubmit = (text.trim().length > 0 || hasFile) && ready && !over && !recording;

  async function addFile(file: File) {
    if (uploads.length >= 1) {
      setNotice('One file per message: the line sends only the first.');
      return;
    }
    const localId = sends.newKey();
    const u: Upload = { localId, name: file.name, contentType: file.type, attachmentId: null, status: 'uploading', warnings: [], error: null };
    // The server would read it to the end before it could say no: nothing is sent.
    if (app && file.size > app.max_upload_bytes) {
      setUploads([{ ...u, status: 'failed', error: refusalSentence(fileTooLarge) }]);
      return;
    }
    setUploads([u]);
    try {
      const res = await api.upload(file);
      setUploads((list) => list.map((x) => (x.localId === localId ? { ...x, attachmentId: res.attachmentId, warnings: res.warnings } : x)));
    } catch (err) {
      setUploads((list) => list.map((x) => (x.localId === localId ? { ...x, status: 'failed', error: err instanceof ApiFailure ? refusalSentence(err.error) : 'Upload failed' } : x)));
    }
  }

  // Record a voice note, upload it with an audio type, send with no body.
  async function toggleRecording() {
    if (recording) {
      recording.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const parts: Blob[] = [];
      rec.ondataavailable = (e) => parts.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(null);
        const type = rec.mimeType || 'audio/webm';
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        void addFile(new File(parts, `voice-note.${ext}`, { type }));
        setText('');
      };
      rec.start();
      setRecording(rec);
    } catch {
      setNotice('The microphone is not available.');
    }
  }

  function submit() {
    if (!canSubmit || inFlight.current) return; // blocks a second Send before React re-renders
    if (chat?.health?.status === 'opted_out' && !window.confirm('This contact opted out. Send anyway?')) return;
    if (options.ignore_quiet_hours && !window.confirm('Send during quiet hours? Only for a recipient of your own.')) return;
    inFlight.current = true;
    const target = chat ?? null;
    const recipient = target?.contact_handle ?? to ?? '';
    const voice = !text.trim() && uploads.length === 1 && uploads[0]!.contentType.startsWith('audio/');
    try {
      const promise = sends.send({
        chatId: target ? target.id : `new:${line.id}:${recipient}`,
        lineId: line.id,
        to: recipient,
        body: voice ? '' : text,
        attachmentIds: uploads.map((u) => u.attachmentId!),
        attachmentNames: uploads.map((u) => u.name),
        replyTo: replyTo?.id ?? null,
        options: { ...options, ...(effect && effectGate.allowed ? { effect } : {}) },
      });
      void promise.then((r) => onSent?.(r)).finally(() => (inFlight.current = false));
    } catch {
      // Nothing left this page: the words stay, and Send works again.
      inFlight.current = false;
      setNotice('Not sent: something went wrong in this page. Try again.');
      return;
    }
    stopTyping();
    userTyped.current = false;
    setText('');
    setUploads([]);
    setEffect(null);
    saveDraft(draftKey, '');
    onClearReply?.();
    field.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== 'Enter') return;
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // IME composition
    if (e.shiftKey || e.altKey) return; // a new line
    if (window.matchMedia('(pointer: coarse)').matches) return; // touch keyboards: Enter adds a line
    e.preventDefault();
    if (e.repeat) return; // a held Enter sends once
    submit();
  }

  const placeholder = composerPlaceholder(chat?.last_service ?? null);
  const fileNotes = [
    hasFile && text.trim() && 'A caption may arrive as a separate message.',
    uploads.some((u) => u.contentType.startsWith('image/')) && 'Photos are sent as JPEG; animated GIFs may arrive still.',
  ].filter(Boolean) as string[];

  return (
    <div className={styles.composer}>
      {(gateNotes.length > 0 || notice || fileNotes.length > 0) && (
        <div className={styles.notes}>
          {gateNotes.map((n) => (
            <div key={n} className={`${ui.notice} ${ui.noticeInfo}`} role="note">
              {n}
            </div>
          ))}
          {fileNotes.map((n) => (
            <div key={n} className={ui.notice}>
              {n}
            </div>
          ))}
          {notice && (
            <div className={`${ui.notice} ${ui.noticeWarning}`} role="status">
              {notice}
            </div>
          )}
        </div>
      )}
      {replyTo && (
        <div className={styles.reply}>
          <span className={styles.replyText}>
            Replying to {replyTo.direction === 'outbound' ? 'yourself' : chat ? chatName(chat) : ''}: {shown(replyTo.body ?? 'a file')}
            {replyGate?.notes.map((n) => ` · ${n}`)}
          </span>
          <button type="button" className={ui.icon} aria-label="Stop replying" onClick={onClearReply}>
            <IconClose size={14} />
          </button>
        </div>
      )}
      {uploads.length > 0 && (
        <div className={styles.chips}>
          {uploads.map((u) => (
            <AttachmentChip key={u.localId} upload={u} onChange={(next) => setUploads((l) => l.map((x) => (x.localId === next.localId ? next : x)))} onRemove={() => setUploads([])} />
          ))}
        </div>
      )}
      {showOptions && (
        <div className={styles.options} aria-label="More options">
          <label title={typingGate.allowed ? undefined : (typingGate.reason ?? '')}>
            <input
              type="checkbox"
              checked={options.use_typing_indicator ?? true}
              disabled={!chat}
              onChange={(e) => setOptions((o) => ({ ...o, use_typing_indicator: e.target.checked }))}
            />
            Typing before send
          </label>
          <label>
            <input type="checkbox" checked={Boolean(options.ignore_quiet_hours)} disabled={line.shared} onChange={(e) => setOptions((o) => ({ ...o, ignore_quiet_hours: e.target.checked }))} />
            Send during quiet hours{line.shared ? ' (no effect on shared lines)' : ''}
          </label>
          <label>
            <input type="checkbox" checked={Boolean(options.priority)} onChange={(e) => setOptions((o) => ({ ...o, priority: e.target.checked }))} />
            Priority (uses the daily reserve)
          </label>
          <label>
            <input type="checkbox" checked={Boolean(options.cancel_on_reply)} onChange={(e) => setOptions((o) => ({ ...o, cancel_on_reply: e.target.checked }))} />
            Cancels if they reply
          </label>
          <label>
            Contact origin
            <select className={ui.input} style={{ width: 'auto', minHeight: 32 }} value={options.contact_origin ?? ''} onChange={(e) => setOptions((o) => ({ ...o, contact_origin: (e.target.value || undefined) as never }))}>
              <option value="">Unknown</option>
              <option value="inbound">Wrote first</option>
              <option value="opted_in">Opted in</option>
              <option value="cold">Cold</option>
            </select>
          </label>
          <label title={effectGate.allowed ? undefined : (effectGate.reason ?? '')}>
            <IconSparkle size={14} /> Effect
            <select
              className={ui.input}
              style={{ width: 'auto', minHeight: 32 }}
              disabled={!effectGate.allowed}
              aria-describedby="effect-reason"
              value={effect ? `${effect.type}:${effect.name}` : ''}
              onChange={(e) => setEffect(EFFECTS.find((x) => `${x.effect.type}:${x.effect.name}` === e.target.value)?.effect ?? null)}
            >
              <option value="">None</option>
              {EFFECTS.map((x) => (
                <option key={`${x.effect.type}:${x.effect.name}`} value={`${x.effect.type}:${x.effect.name}`}>
                  {x.label}
                </option>
              ))}
            </select>
            {!effectGate.allowed && <span id="effect-reason" className={ui.muted}>{effectGate.reason}</span>}
          </label>
        </div>
      )}
      <div className={styles.row}>
        <label className={ui.icon} title={attachGate.allowed ? 'Attach a file' : attachGate.reason} aria-disabled={!attachGate.allowed} style={{ cursor: attachGate.allowed ? 'pointer' : 'not-allowed' }}>
          <IconAttach />
          <span className="visually-hidden">{attachGate.allowed ? 'Attach a file' : `Attach a file: ${attachGate.reason}`}</span>
          <input
            type="file"
            hidden
            disabled={!attachGate.allowed}
            data-testid="attach"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void addFile(f);
              e.target.value = '';
            }}
          />
        </label>
        <button
          type="button"
          className={ui.icon}
          disabled={!voiceGate.allowed || (hasFile && !recording)}
          title={voiceGate.allowed ? (recording ? 'Stop recording' : 'Record a voice note') : voiceGate.reason}
          aria-label={voiceGate.allowed ? (recording ? 'Stop recording' : 'Record a voice note') : `Record a voice note: ${voiceGate.reason}`}
          onClick={() => void toggleRecording()}
        >
          <IconMic />
        </button>
        <textarea
          ref={field}
          className={styles.field}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={`Message ${chat ? chatName(chat) : ''}`.trim()}
          aria-describedby="composer-hint"
          onChange={(e) => {
            userTyped.current = true;
            setText(e.target.value);
          }}
          onKeyDown={onKeyDown}
          onBlur={stopTyping}
        />
        <button type="button" className={styles.send} disabled={!canSubmit} onClick={submit} aria-label="Send">
          <IconSend />
        </button>
      </div>
      <span id="composer-hint" className="visually-hidden">
        Enter sends. Shift+Enter adds a line.
      </span>
      <div className={styles.meta}>
        <span style={{ display: 'inline-flex', gap: 12, alignItems: 'center' }}>
          <button type="button" className={ui.link} aria-expanded={showOptions} onClick={() => setShowOptions((v) => !v)}>
            More options
          </button>
          {recording && <span className={styles.recording}>Recording…</span>}
          {saved && <span>Draft saved</span>}
          {!typingGate.allowed && chat && <span title={typingGate.reason}>Typing indicator off: {typingGate.reason}</span>}
        </span>
        {text.length >= COUNTER_FROM && (
          <span className={`${styles.counter} ${over ? styles.over : ''}`} aria-live="polite">
            {text.length}/{LIMIT}
            {over && ' · Shorten it to send'}
          </span>
        )}
      </div>
      <QuotaMeter lineId={line.id} chat={chat} />
    </div>
  );
}
