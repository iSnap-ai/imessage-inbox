'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiFailure } from '@/client/api';
import { clearFailed, SIGNED_OUT_KEY, startLive, useLive } from '@/client/live';
import { clearAllDrafts } from '@/client/drafts';
import { hasFeature } from '@/lib/view';
import styles from './Panel.module.css';
import ui from './ui.module.css';

const KEY_KIND: Record<string, string> = {
  demo: 'None (demo mode)',
  api_live: 'API key (live label)',
  api_test: 'API key (test label): sends real messages to real people',
  trial: 'Trial key',
  unknown: 'Unrecognized key format',
};

/**
 * Signed out: a full page load, so that the messages this page holds and its
 * live channel are gone. If the browser brings this page back from its
 * back/forward cache, it loads again, and the server asks for the password.
 */
function leave(): void {
  try {
    localStorage.setItem(SIGNED_OUT_KEY, String(Date.now())); // the other tabs leave too
  } catch {
    // storage full or disabled
  }
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) window.location.reload();
  });
  window.location.replace('/login');
}

/** Settings: mode, key, read receipts, API status, fleet benchmark, webhooks, sign-out. */
export function SettingsView() {
  const live = useLive();
  const router = useRouter();
  const [status, setStatus] = useState<Awaited<ReturnType<typeof api.status>> | null>(null);
  useEffect(() => {
    startLive();
    void api.status(true).then(setStatus).catch(() => undefined);
  }, []);
  const [signOutFailed, setSignOutFailed] = useState(false);
  async function signOut() {
    setSignOutFailed(false);
    try {
      await api.logout();
    } catch (err) {
      // 401: the session was over already.
      if (!(err instanceof ApiFailure && err.error.status === 401)) return setSignOutFailed(true);
    }
    clearAllDrafts();
    clearFailed();
    leave();
  }
  const fleet = status?.fleet;
  return (
    <main className={styles.page} style={{ margin: '0 auto' }}>
      <div className={styles.headRow}>
        <h1 className={styles.title}>Settings</h1>
        <Link href="/inbox" className={ui.button}>
          Back to the inbox
        </Link>
      </div>
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>This deployment</h2>
        <dl className={styles.kv}>
          <dt>Mode</dt>
          <dd>{live.app?.mode === 'demo' ? 'Demo: fictional data, nothing is sent' : 'Live'}</dd>
          <dt>Key</dt>
          <dd>{KEY_KIND[live.app?.key_kind ?? 'unknown']}</dd>
          <dt>Read receipts</dt>
          <dd>{live.app?.read_receipts === 'manual' ? 'Sent only with the "Send read receipt" button' : 'Sent when a chat with unread messages is opened'}</dd>
          <dt>Received files</dt>
          <dd>{hasFeature(live.app, 'archive') && live.app?.archive_attachments ? 'Copied before they expire (72 h)' : 'Not copied: they expire after 72 h'}</dd>
          <dt>Connection</dt>
          <dd>{live.connection.state}</dd>
          <dt>iSnap</dt>
          <dd>
            {status ? `${status.api.status}${status.api.version ? ` · API ${status.api.version}` : ''}` : '…'}
          </dd>
        </dl>
      </section>
      {fleet && (
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Fleet benchmark</h2>
          <p className={`${ui.small} ${ui.muted}`} style={{ margin: 0 }}>
            Figures for all iSnap lines, anonymous. No API field gives one line&apos;s own two-way rate.
          </p>
          <dl className={styles.kv}>
            <dt>Median replies per 100 contacts</dt>
            <dd>{fleet.median ?? '–'}</dd>
            <dt>Lowest tenth</dt>
            <dd>{fleet.lowest_tenth ?? '–'}</dd>
            <dt>Back per 100</dt>
            <dd>{fleet.back_per_100 ?? '–'}</dd>
            <dt>Lines rated</dt>
            <dd>{fleet.rated ?? '–'}</dd>
            <dt>One-way lines</dt>
            <dd>{fleet.one_way ?? '–'}</dd>
          </dl>
        </section>
      )}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Events</h2>
        <Link href="/settings/webhooks" className={ui.button} style={{ alignSelf: 'flex-start' }}>
          Webhook subscriptions and deliveries
        </Link>
      </section>
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Session</h2>
        <div className={styles.formRow}>
          {live.app?.mode === 'demo' && (
            <button type="button" className={ui.button} onClick={() => void api.demo({ action: 'reset' }).then(() => router.push('/inbox'))}>
              Reset the demo
            </button>
          )}
          <button
            type="button"
            className={ui.button}
            onClick={() => void signOut()}
          >
            Sign out (clears drafts on this browser)
          </button>
        </div>
        {signOutFailed && (
          <div role="alert" className={`${ui.notice} ${ui.noticeDanger}`}>
            Could not sign out. Try again.
          </div>
        )}
      </section>
    </main>
  );
}
