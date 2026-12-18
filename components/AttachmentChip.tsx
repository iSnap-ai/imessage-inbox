'use client';
import { useEffect, useState } from 'react';
import { api } from '@/client/api';
import { shown } from '@/client/text';
import { IconClose } from './Icons';
import styles from './Composer.module.css';
import ui from './ui.module.css';

export interface Upload {
  localId: string;
  name: string;
  contentType: string;
  attachmentId: string | null;
  status: string; // uploading, transcoding, ready, failed, or an unknown value (= waiting)
  warnings: string[];
  error: string | null;
}

const WORDS: Record<string, string> = { uploading: 'Uploading…', pending: 'Uploading…', transcoding: 'Converting…', ready: 'Ready', failed: 'Failed' };
const WARNINGS: Record<string, string> = { large_attachment_may_delay_delivery: 'Large file: delivery may take longer.' };

/**
 * An upload: polls GET /api/attachments/{id} every 3 s (no event exists, and iSnap
 * checks every 30 s) until the file is ready or failed. Send stays disabled
 * until then: a file that is not ready is silently left out.
 */
export function AttachmentChip({ upload, onChange, onRemove }: { upload: Upload; onChange: (u: Upload) => void; onRemove: () => void }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!upload.attachmentId || upload.status === 'ready' || upload.status === 'failed') return;
    const t = setTimeout(async () => {
      try {
        const a = await api.attachment(upload.attachmentId!);
        onChange({ ...upload, status: a.status, warnings: [...new Set([...upload.warnings, ...a.warnings])] });
      } catch {
        // keep polling
      }
      setTick((n) => n + 1);
    }, 3000);
    return () => clearTimeout(t);
  }, [upload, tick, onChange]);
  const name = shown(upload.name);
  const words = upload.error ?? WORDS[upload.status] ?? 'Waiting…';
  return (
    <span className={styles.attachment} data-attachment-status={upload.status}>
      <span>{name}</span>
      <span className={upload.status === 'failed' || upload.error ? ui.chipDanger : ui.muted} role="status">
        {words}
      </span>
      {upload.warnings.map((w) => (
        <span key={w} className={`${ui.chip} ${ui.chipWarning}`}>
          {WARNINGS[w] ?? w}
        </span>
      ))}
      <button type="button" className={ui.icon} style={{ width: 32, height: 32 }} aria-label={`Remove ${name}`} onClick={onRemove}>
        <IconClose size={14} />
      </button>
    </span>
  );
}
