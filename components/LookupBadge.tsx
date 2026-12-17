'use client';
import { useEffect, useRef, useState } from 'react';
import type { LookupView } from '@/lib/view';
import { api, ApiFailure } from '@/client/api';
import { refusalSentence } from '@/lib/copy/errors';
import ui from './ui.module.css';

/**
 * I1: iMessage lookup before a new conversation. 800 ms after the number
 * becomes valid, or on "Check"; never on every keystroke. A pending answer is
 * repeated after `retry_after` (default 4 s), at most 3 times, then Unknown.
 * Lookup is never required and does not route the send.
 */
export function LookupBadge({ handle, lineId, noSmsLine, onResult, auto = true }: { handle: string | null; lineId: string; noSmsLine: boolean; onResult: (r: LookupView | null) => void; auto?: boolean }) {
  const [state, setState] = useState<{ text: string; tone?: string } | null>(null);
  const run = useRef(0);

  async function check(h: string) {
    const id = ++run.current;
    setState({ text: 'Checking…', tone: '' });
    try {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const r = await api.lookup(h, lineId);
        if (id !== run.current) return;
        if (!r.pending) {
          onResult(r);
          if (r.imessage === true) setState({ text: 'Can receive iMessage', tone: ui.chipSuccess });
          else if (r.imessage === false) setState({ text: noSmsLine ? 'This line cannot reach this number' : 'No iMessage: will go as SMS or RCS if the line can', tone: noSmsLine ? ui.chipDanger : ui.chipWarning });
          else setState({ text: 'Unknown', tone: '' });
          return;
        }
        if (attempt === 3) break;
        await new Promise((res) => setTimeout(res, (r.retry_after ?? 4) * 1000));
        if (id !== run.current) return;
      }
      onResult(null);
      setState({ text: 'Unknown', tone: '' });
    } catch (err) {
      if (id === run.current) setState({ text: err instanceof ApiFailure ? refusalSentence(err.error) : 'Unknown', tone: ui.chipWarning });
    }
  }

  // The parent remounts this badge (key) when the handle or line changes.
  useEffect(() => {
    if (!handle || !auto) return;
    const t = setTimeout(() => void check(handle), 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, lineId, auto]);

  return (
    <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
      <button type="button" className={ui.button} disabled={!handle} onClick={() => handle && void check(handle)}>
        Check
      </button>
      {state && (
        <span className={`${ui.chip} ${state.tone}`} role="status" data-lookup>
          {state.text}
        </span>
      )}
    </span>
  );
}
