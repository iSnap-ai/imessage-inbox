'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLive } from '@/client/live';
import { api } from '@/client/api';
import { clock } from '@/lib/copy/time';
import ui from './ui.module.css';

const WORDS: Record<string, string> = {
  live: 'Live',
  reconnecting: 'Reconnecting…',
  syncing: 'Syncing…',
  auth_error: 'The API key was refused.',
  stream_limit: 'Event stream limit reached',
  webhooks: 'Webhooks',
  demo: 'Demo',
};

/** Footer: the live connection (spec §4.7) and the API status (O15). */
export function ConnectionIndicator() {
  const { connection, app } = useLive();
  const [apiStatus, setApiStatus] = useState<string>('');
  useEffect(() => {
    void api
      .status()
      .then((s) => setApiStatus(`iSnap: ${s.api.status}${s.api.version ? ` · API ${s.api.version}` : ''}`))
      .catch(() => setApiStatus(''));
  }, []);
  const tone = connection.state === 'live' || connection.state === 'webhooks' ? ui.dotOk : connection.state === 'auth_error' ? ui.dotBad : ui.dotWarn;
  let words = WORDS[connection.state] ?? connection.state;
  if (connection.state === 'stream_limit' && connection.retry_after_s) words += `: retry in ${connection.retry_after_s} s`;
  if (connection.state === 'webhooks' && connection.last_event_at) words += ` · last event ${clock(connection.last_event_at)}`;
  return (
    <>
      <span role="status" aria-live="polite" data-connection={connection.state} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <span className={`${ui.dot} ${tone}`} aria-hidden="true" />
        {words}
      </span>
      <span style={{ display: 'inline-flex', gap: 12 }}>
        {app?.mode === 'live' && <span>{apiStatus}</span>}
        <Link href="/settings">Settings</Link>
      </span>
    </>
  );
}
