'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api, ApiFailure } from '@/client/api';
import { loadApp, useLive } from '@/client/live';
import { hasFeature } from '@/lib/view';
import { refusalSentence } from '@/lib/copy/errors';
import { when } from '@/lib/copy/time';
import styles from './Panel.module.css';
import ui from './ui.module.css';

type Data = Awaited<ReturnType<typeof api.webhooks>>;

/**
 * I14: subscriptions, their health and failed deliveries. Creating and rotating
 * secrets is done by a person with scripts/webhook-create.ts and
 * scripts/webhook-rotate.ts, never from this page.
 */
export function WebhooksView() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // I14 actions: hidden when the server does not list webhook_admin.
  const { app } = useLive();
  const admin = hasFeature(app, 'webhook_admin');
  useEffect(() => {
    if (!app) void loadApp().catch(() => undefined);
  }, [app]);
  const load = useCallback(() => {
    void api
      .webhooks()
      .then(setData)
      .catch((e) => setError(e instanceof ApiFailure ? refusalSentence(e.error) : 'Could not load.'));
  }, []);
  useEffect(load, [load]);

  async function act(body: Parameters<typeof api.webhookAction>[0], confirmText: string, done: string) {
    if (!window.confirm(confirmText)) return;
    try {
      await api.webhookAction(body);
      setStatus(done);
      load();
    } catch (e) {
      setStatus(e instanceof ApiFailure ? refusalSentence(e.error) : 'Failed.');
    }
  }

  return (
    <main className={styles.page} style={{ margin: '0 auto' }}>
      <div className={styles.headRow}>
        <h1 className={styles.title}>Webhooks</h1>
        <Link href="/settings" className={ui.button}>
          Settings
        </Link>
      </div>
      <p className={`${ui.small} ${ui.muted}`} style={{ margin: 0 }}>
        Events arrive by {data?.mode === 'webhook' ? 'signed webhooks' : "iSnap's event stream"} in this deployment. Create a subscription with <code>npm run webhook:create</code>, rotate its secret with <code>npm run webhook:rotate</code>.
      </p>
      {error && <div className={`${ui.notice} ${ui.noticeDanger}`}>{error}</div>}
      {data?.subscriptions.length === 0 && <p className={ui.muted}>No subscriptions.</p>}
      {data?.subscriptions.map((w) => {
        const suspended = (w.failure_count ?? 0) >= 10 || w.failed.some((d) => d.status === 'pending' && d.next_retry_at === null);
        return (
          <section key={w.id} className={styles.section}>
            <h2 className={styles.sectionTitle}>{w.url}</h2>
            <dl className={styles.kv}>
              <dt>State</dt>
              <dd>{w.active ? 'Active' : 'Inactive'}</dd>
              <dt>Events</dt>
              <dd>{w.events.join(', ')}</dd>
              {w.failure_count !== null && (
                <>
                  <dt>Failures in a row</dt>
                  <dd>{w.failure_count}</dd>
                </>
              )}
              {w.last_success_at && (
                <>
                  <dt>Last success</dt>
                  <dd>{when(w.last_success_at)}</dd>
                </>
              )}
              {w.last_failure_at && (
                <>
                  <dt>Last failure</dt>
                  <dd>{when(w.last_failure_at)}</dd>
                </>
              )}
            </dl>
            {admin && !w.active && (
              <button type="button" className={ui.button} style={{ alignSelf: 'flex-start' }} onClick={() => void act({ action: 'activate', id: w.id }, 'Turn this subscription on?', 'Turned on.')}>
                Turn on
              </button>
            )}
            {suspended && (
              <div className={`${ui.notice} ${ui.noticeWarning}`}>
                Possibly suspended: no field reports a suspension, and turning it on does not end one. Only a 2xx answer to iSnap&apos;s probe does. Events missed meanwhile are caught up by reconcile.
                {admin && (
                  <>
                    {' '}
                    <button type="button" className={ui.link} onClick={() => void act({ action: 'reconcile' }, 'Run a catch-up now?', 'Caught up.')}>
                      Catch up now
                    </button>
                  </>
                )}
              </div>
            )}
            <h3 className={styles.sectionTitle}>Failed deliveries</h3>
            {w.failed.length === 0 ? (
              <p className={ui.muted}>None.</p>
            ) : (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Event</th>
                    <th>Answer</th>
                    <th>Attempt</th>
                    <th>Created</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {w.failed.map((d) => (
                    <tr key={d.id}>
                      <td>{d.event_type ?? '–'}</td>
                      <td>{d.response_status ?? 'no answer'}</td>
                      <td>{d.attempt_number}</td>
                      <td>{when(d.created_at)}</td>
                      <td>
                        {admin && (d.status === 'failed' || d.status === 'success') && (
                          <button type="button" className={ui.button} onClick={() => void act({ action: 'replay', id: w.id, delivery_id: d.id }, 'Replay this delivery? The event id stays the same, so it is applied once.', 'Replay requested.')}>
                            Replay
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        );
      })}
      {status && (
        <div role="status" className={ui.notice}>
          {status}
        </div>
      )}
    </main>
  );
}
