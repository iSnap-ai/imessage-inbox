'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { LineConfigView, LineHealthView, LineReportView, QueuePage, QuotaView, ScorePoint } from '@/lib/view';
import { api, ApiFailure } from '@/client/api';
import { setLines, useLive } from '@/client/live';
import { bytes, formatHandle, lineBadge, lineDot, lineLabel, shortDate } from '@/client/format';
import { holdSentence } from '@/lib/copy/holds';
import { refusalSentence } from '@/lib/copy/errors';
import { clock, clockIn, when } from '@/lib/copy/time';
import { IconBack } from './Icons';
import styles from './Panel.module.css';
import thread from './Thread.module.css';
import ui from './ui.module.css';

const OUTBOUND: Record<string, string> = {
  reactions_out: 'Reactions, and threaded replies shown as replies',
  reaction_remove_out: 'Removing a reaction',
  mark_read_out: 'Read receipts to contacts',
  effects: 'Message effects',
  typing_out: 'Your typing indicator',
  lookup_probe: 'iMessage lookup through this line',
  sms_fallback: 'SMS to contacts without iMessage',
  send_attachment: 'Sending files',
};
const INBOUND: Record<string, string> = {
  reactions_in: "Contacts' reactions do not reach this line.",
  read_receipts_in: "Contacts' read receipts do not reach this line.",
  typing_in: "Contacts' typing does not reach this line.",
};
const PROTECTION: Record<string, string> = { slowed: 'slowing', paused: 'pausing', protect: 'protecting', down: 'holding' };

/** I10: the line panel. Everything read only, except owned_since (local) and the label (O18). */
export function LinePanel({ lineId }: { lineId: string }) {
  const live = useLive();
  const line = live.lines.find((l) => l.id === lineId);
  const attention = useAttention(lineId);
  const [health, setHealth] = useState<LineHealthView | null>(null);
  const [quota, setQuota] = useState<QuotaView | null>(null);
  const [config, setConfig] = useState<LineConfigView | null>(null);
  const [report, setReport] = useState<LineReportView | null>(null);
  const [score, setScore] = useState<ScorePoint[]>([]);
  const [queue, setQueue] = useState<QueuePage | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  /** Held and queued items, deduplicated on id. */
  const fetchQueue = useCallback(async (): Promise<QueuePage | null> => {
    const [held, queued] = await Promise.all([api.lineQueue(lineId, 'scheduled').catch(() => null), api.lineQueue(lineId, 'queued').catch(() => null)]);
    if (!held && !queued) return null;
    const items = [...(held?.items ?? []), ...(queued?.items ?? [])].filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i);
    return { summary: (held ?? queued)!.summary, items, next_cursor: null };
  }, [lineId]);

  const quotaVersion = live.quotaVersion[lineId];
  useEffect(() => {
    void api.lineHealth(lineId).then(setHealth).catch(() => setHealth(null));
    void api.lineQuota(lineId).then(setQuota).catch(() => null);
    void api.lineConfig(lineId).then(setConfig).catch(() => null);
    void api.lineReport(lineId).then(setReport).catch(() => null);
    void api.lineScore(lineId).then(setScore).catch(() => null);
    void fetchQueue().then(setQueue);
  }, [lineId, fetchQueue, quotaVersion]);

  if (!line) return <div className={styles.page}>Loading…</div>;
  const dot = lineDot(line);
  const p = line.protection;

  async function cancel(id: string) {
    try {
      await api.cancel(id);
      setMsg('Cancelled.');
    } catch (err) {
      setMsg(err instanceof ApiFailure ? refusalSentence(err.error) : 'It already left.');
    }
    void fetchQueue().then(setQueue);
  }

  return (
    <div className={styles.page} aria-label="Line details">
      <div className={styles.headRow}>
        <Link href={`/inbox?line=${line.id}`} className={`${ui.icon} ${thread.back}`} aria-label="Back to conversations">
          <IconBack />
        </Link>
        <h1 className={styles.title} style={{ flex: 1 }}>
          {lineLabel(line)}
        </h1>
        <span className={ui.chip}>{lineBadge(line)}</span>
        <span className={ui.chip}>
          <span className={`${ui.dot} ${dot.tone === 'ok' ? ui.dotOk : dot.tone === 'warn' ? ui.dotWarn : dot.tone === 'bad' ? ui.dotBad : ui.dotOff}`} /> {dot.label}
        </span>
      </div>

      {p?.state && p.state !== 'normal' && (
        <div className={`${ui.notice} ${ui.noticeWarning}`} role="note">
          iSnap is {PROTECTION[p.state] ?? 'holding'} this line{p.still_sending ? `: still sending ${p.still_sending}` : ''}.
        </div>
      )}
      {attention.map((a) => (
        <div key={a.line_id} className={`${ui.notice} ${ui.noticeDanger}`} role="note">
          {a.detail_withheld ? 'iSnap is aware of a problem. Email support@isnap.ai with this line id.' : `Needs attention: ${a.reasons.join(', ').replaceAll('_', ' ')}`}
          {a.since && ` (since ${when(a.since)})`}
        </div>
      ))}
      {line.status === 'reserved' && <div className={`${ui.notice} ${ui.noticeWarning}`}>Not ready to send.</div>}
      {line.ended && <div className={`${ui.notice} ${ui.noticeDanger}`}>This line was terminated.</div>}
      {line.cancel_at && <div className={`${ui.notice} ${ui.noticeWarning}`}>Ends {shortDate(line.cancel_at)}. Queued and held messages fail when the line is terminated.</div>}
      {line.pending_variant && (
        <div className={ui.notice}>
          Becomes {line.pending_variant.inbound_only ? 'inbound-only' : 'two-way'} on {shortDate(line.pending_variant.effective_at)}.
        </div>
      )}

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Health</h2>
        <Health health={health} />
      </section>

      {quota && (
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Sending limits</h2>
          <dl className={styles.kv}>
            {(
              [
                ['New contacts (24 h)', quota.new_contacts],
                ['Known contacts (24 h)', quota.known_contacts],
                ['Messages (24 h)', quota.messages],
                ['Hourly', quota.hourly],
                ['Per minute', quota.minute],
              ] as const
            ).map(([label, b]) => (
              <div key={label} style={{ display: 'contents' }}>
                <dt>{label}</dt>
                <dd className={b.warning ? ui.chipWarning : undefined}>
                  {b.used}/{b.limit}
                  {b.used >= b.limit ? ` · room at ${b.frees_at ? clock(b.frees_at) : 'no known time'}` : ''}
                </dd>
              </div>
            ))}
            <dt>Replies today</dt>
            <dd>
              {quota.replies.used}/{quota.replies.limit}
            </dd>
            {quota.priority && (
              <>
                <dt>Priority sends</dt>
                <dd>{quota.priority.remaining} left today</dd>
              </>
            )}
            {quota.warming && (
              <>
                <dt>Warming</dt>
                <dd>{quota.warming.stage.replace('_', ' ')}</dd>
              </>
            )}
          </dl>
          <p className={`${ui.xs} ${ui.muted}`} style={{ margin: 0 }}>
            Counters are rolling: nothing resets at midnight.
          </p>
        </section>
      )}

      {(line.health_score || report) && (
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Risk score</h2>
          <p style={{ margin: 0 }}>
            {line.health_score?.score ?? report?.score ?? '–'} · {line.health_score?.band ?? report?.band} risk <span className={ui.muted}>(a higher score means more risk)</span>
          </p>
          {score.length > 1 && <Sparkline points={score} />}
          {line.health_score?.top_factors.length ? (
            <ul className={styles.list}>
              {line.health_score.top_factors.map((f) => (
                <li key={f.id}>{f.label}</li>
              ))}
            </ul>
          ) : null}
          {report?.items.map((i) => (
            <div key={i.factor_id} className={ui.notice}>
              <div>{i.explanation}</div>
              <div>
                <strong>What to do:</strong> {i.action}
              </div>
            </div>
          ))}
        </section>
      )}

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Queue</h2>
        {queue ? (
          <>
            <p className={ui.small} style={{ margin: 0 }}>
              {queue.summary.total_scheduled} held · {queue.summary.total_queued} queued
              {queue.summary.next_scheduled_at ? ` · next leaves ${when(queue.summary.next_scheduled_at)}` : ''}
              {queue.summary.timezone ? ` · line time zone ${queue.summary.timezone}` : ''}
            </p>
            {queue.items.length === 0 ? (
              <p className={ui.muted}>Nothing waiting.</p>
            ) : (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>To</th>
                    <th>Message</th>
                    <th>Leaves</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {queue.items.map((i) => (
                    <tr key={i.id} data-queue-item={i.id}>
                      <td>{formatHandle(i.to)}</td>
                      <td>
                        {i.body || <span className={ui.muted}>No text</span>}
                        <div className={`${ui.xs} ${ui.muted}`}>
                          {i.status === 'scheduled' ? holdSentence(i.schedule_reason) : 'Queued'} · #{i.queue_position}
                          {i.is_new_contact ? ' · new contact' : ''}
                        </div>
                      </td>
                      <td>
                        {i.scheduled_for ? when(i.scheduled_for) : 'When the contact replies'}
                        {i.scheduled_for && i.timezone && <div className={`${ui.xs} ${ui.muted}`}>their time {clockIn(i.scheduled_for, i.timezone)}</div>}
                      </td>
                      <td>
                        {i.cancellable ? (
                          <button type="button" className={ui.button} onClick={() => void cancel(i.id)}>
                            Cancel
                          </button>
                        ) : (
                          <span className={`${ui.xs} ${ui.muted}`}>Not a message</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {msg && <div role="status" className={ui.notice}>{msg}</div>}
          </>
        ) : (
          <p className={ui.muted}>The queue could not be read.</p>
        )}
      </section>

      {config && (
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Configuration (read only)</h2>
          <dl className={styles.kv}>
            <dt>When a limit is reached</dt>
            <dd>{config.quota_overflow_behavior === 'queue' ? 'Holds the message' : 'Refuses instead of holding'}</dd>
            <dt>Time zone</dt>
            <dd>{config.timezone}</dd>
            <dt>Quiet hours</dt>
            <dd>{quietHours(config.activity_curve)}</dd>
            <dt>Typing before a message</dt>
            <dd>{config.default_use_typing_indicator ? 'On by default' : 'Off by default'}</dd>
            {config.reply_window_hours !== null && (
              <>
                <dt>Reply window</dt>
                <dd>{config.reply_window_hours} h</dd>
              </>
            )}
          </dl>
        </section>
      )}

      <LineSettings lineId={line.id} ownedSince={line.owned_since} label={line.label} />
    </div>
  );
}

function useAttention(lineId: string) {
  const [entries, setEntries] = useState<Awaited<ReturnType<typeof api.attention>>>([]);
  const live = useLive();
  useEffect(() => {
    void api.attention().then((all) => setEntries(all.filter((e) => e.line_id === lineId))).catch(() => undefined);
  }, [lineId, live.lines]);
  return entries;
}

function Health({ health }: { health: LineHealthView | null }) {
  if (!health) return <p className={ui.muted}>Loading…</p>;
  if (health.kind === 'not_exposed') {
    return <p className={`${ui.small} ${ui.muted}`} style={{ margin: 0 }}>iSnap does not expose device health for this kind of line. Problems show under Attention (after 15 minutes).</p>;
  }
  if (health.kind === 'rental') return <p style={{ margin: 0 }}>State: {health.state ?? 'unknown'}</p>;
  const caps = health.runtime_capabilities ?? {};
  return (
    <>
      <dl className={styles.kv}>
        <dt>State</dt>
        <dd>{health.state}</dd>
        <dt>Device</dt>
        <dd>{health.device_state ?? 'unknown'}</dd>
        <dt>Last heartbeat</dt>
        <dd>{health.last_heartbeat_at ? when(health.last_heartbeat_at) : 'none'}</dd>
        {health.last_offline_at && (
          <>
            <dt>Last offline</dt>
            <dd>{when(health.last_offline_at)}</dd>
          </>
        )}
        <dt>Apple ID</dt>
        <dd>{health.apple_id_flagged ? 'Flagged by Apple' : 'OK'}</dd>
        {health.bridge_version && (
          <>
            <dt>Bridge</dt>
            <dd>{health.bridge_version}</dd>
          </>
        )}
        {health.storage_free_bytes !== null && (
          <>
            <dt>Free storage</dt>
            <dd>{bytes(health.storage_free_bytes)}</dd>
          </>
        )}
        {health.daily_quota_remaining !== null && (
          <>
            <dt>Messages left today</dt>
            <dd>{health.daily_quota_remaining}</dd>
          </>
        )}
        {health.last_error && (
          <>
            <dt>Last error</dt>
            <dd>{health.last_error}</dd>
          </>
        )}
      </dl>
      {health.warnings.length > 0 && <div className={`${ui.notice} ${ui.noticeWarning}`}>{health.warnings.join(', ').replaceAll('_', ' ')}</div>}
      <h3 className={styles.sectionTitle}>Device features</h3>
      <ul className={styles.list} aria-label="Outbound device features">
        {Object.entries(OUTBOUND).map(([key, label]) => (
          <li key={key} className={styles.cap}>
            <span>{label}</span>
            <span className={`${ui.chip} ${caps[key] === 'active' ? ui.chipSuccess : caps[key] === 'degraded' ? ui.chipWarning : caps[key] ? ui.chipDanger : ''}`}>{caps[key] ?? 'not reported'}</span>
          </li>
        ))}
      </ul>
      <ul className={styles.list} aria-label="Inbound device features">
        {Object.entries(INBOUND).map(([key, note]) =>
          caps[key] && caps[key] !== 'active' ? (
            <li key={key} className={`${ui.notice}`} data-inbound-note={key}>
              {note}
            </li>
          ) : null,
        )}
      </ul>
    </>
  );
}

function quietHours(curve: { hour: number; weight: number }[]): string {
  const quiet = curve.filter((c) => c.weight === 0).map((c) => c.hour);
  if (quiet.length === 0) return 'None';
  return `${quiet.length} hours with no sending (${quiet[0]}:00 to ${(quiet.at(-1)! + 1) % 24}:00 by the line's clock, applied in the recipient's time)`;
}

function Sparkline({ points }: { points: ScorePoint[] }) {
  const values = points.map((p) => p.score ?? 0);
  const max = Math.max(100, ...values);
  const d = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${(i / (values.length - 1)) * 100},${40 - (v / max) * 36}`).join(' ');
  return (
    <svg className={styles.spark} viewBox="0 0 100 42" preserveAspectRatio="none" role="img" aria-label={`Risk score over ${points.length} days`}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** I13 owned_since and O18 label. */
function LineSettings({ lineId, ownedSince, label }: { lineId: string; ownedSince: string | null; label: string | null }) {
  const live = useLive();
  const [owned, setOwned] = useState(ownedSince ? ownedSince.slice(0, 10) : '');
  const [name, setName] = useState(label ?? '');
  const [status, setStatus] = useState<string | null>(null);
  async function save(patch: { owned_since?: string | null; label?: string | null }) {
    try {
      const updated = await api.patchLine(lineId, patch);
      setLines(live.lines.map((l) => (l.id === updated.id ? updated : l)));
      setStatus('Saved.');
    } catch (err) {
      setStatus(err instanceof ApiFailure ? refusalSentence(err.error) : 'Not saved.');
    }
  }
  return (
    <section className={styles.section}>
      <h2 className={styles.sectionTitle}>This inbox</h2>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          void save({ owned_since: owned || null });
        }}
      >
        <label className={styles.field}>
          Owned since
          <input className={ui.input} type="date" value={owned} onChange={(e) => setOwned(e.target.value)} />
        </label>
        <span className={`${ui.xs} ${ui.muted}`}>
          Hides a previous owner&apos;s chats and events. No event announces a transfer, so set the date yourself. A date later than the real one also hides your own messages from that interval.
        </span>
        <div>
          <button className={ui.button} type="submit">
            Save date
          </button>
        </div>
      </form>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          void save({ label: name || null });
        }}
      >
        <label className={styles.field}>
          Label
          <input className={ui.input} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Front desk" />
        </label>
        <span className={`${ui.xs} ${ui.muted}`}>Anyone with the line id can read this, and it stays on the line. Use no personal data.</span>
        <div>
          <button className={ui.button} type="submit">
            Save label
          </button>
        </div>
      </form>
      {status && <div role="status" className={ui.notice}>{status}</div>}
    </section>
  );
}
