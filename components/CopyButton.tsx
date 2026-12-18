'use client';
import { useState, type ReactNode } from 'react';
import { copyText } from '@/client/clipboard';
import ui from './ui.module.css';

/** Copies a text, and says so when the browser does not allow it. */
export function CopyButton({ text, children }: { text: string; children: ReactNode }) {
  const [failed, setFailed] = useState(false);
  return (
    <button type="button" className={ui.button} onClick={() => void copyText(text).then((ok) => setFailed(!ok))}>
      {failed ? 'Could not copy' : children}
    </button>
  );
}
