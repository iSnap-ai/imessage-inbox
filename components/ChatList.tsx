'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { api } from '@/client/api';
import { numbered, stamp, upsertChats, useLive } from '@/client/live';
import { chatName, lineLabel } from '@/client/format';
import { shown } from '@/client/text';
import type { ChatView, MessageView } from '@/lib/view';
import { ChatRow } from './ChatRow';
import { EmptyState } from './EmptyState';
import { IconPlus, IconSearch } from './Icons';
import { isTyping } from './Shell';
import styles from './List.module.css';
import ui from './ui.module.css';

type Filter = 'all' | 'unread' | 'health';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'health', label: 'Needs attention' },
];

/**
 * The conversation list. Pages come from the local store; live patches
 * keep rows current; rows are sorted on the client by last activity. Search
 * is local, by name or number, and the terms never go in a URL.
 */
export function ChatList({ line, selectedChat }: { line: string | null; selectedChat?: string }) {
  const live = useLive();
  const router = useRouter();
  const params = useSearchParams();
  const filter = (params.get('view') as Filter) || 'all';
  const [search, setSearch] = useState('');
  const [searchIds, setSearchIds] = useState<string[] | null>(null);
  const [messageHits, setMessageHits] = useState<MessageView[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [cursor, setCursor] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  /** Loads a page of the list. Responses are numbered: an older answer never overwrites a newer one. */
  const load = useCallback(
    (more: string | null) => {
      const req = numbered('chat-list');
      const since = stamp();
      return api.chats({ line, filter, cursor: more }).then(
        (page) => {
          if (!req.isLatest()) return;
          upsertChats(page.items, since);
          setCursor(page.next_cursor);
          setState('ready');
        },
        () => {
          if (req.isLatest()) setState('error');
        },
      );
    },
    [line, filter],
  );

  useEffect(() => {
    void load(null);
  }, [load, live.epoch]);

  // Local search (POST: terms in the body). Debounced.
  useEffect(() => {
    const terms = search.trim();
    if (!terms) return;
    const t = setTimeout(async () => {
      const req = numbered('chat-search');
      const since = stamp();
      const [chats, hits] = await Promise.all([api.chats({ line, filter, search: terms }).catch(() => null), api.search(terms).catch(() => [])]);
      if (!req.isLatest() || !chats) return;
      upsertChats(chats.items, since);
      setSearchIds(chats.items.map((c) => c.id));
      setMessageHits(hits.slice(0, 20));
    }, 250);
    return () => clearTimeout(t);
  }, [search, line, filter]);

  const rows = useMemo(() => {
    const matches = (c: ChatView) =>
      !c.hidden_by_owned_since &&
      (!line || c.line_id === line) &&
      (filter !== 'unread' || c.unread > 0) &&
      (filter !== 'health' || ['at_risk', 'critical', 'opted_out'].includes(c.health?.status ?? ''));
    const ids = search.trim() ? searchIds : null;
    const pool = ids ? ids.map((id) => live.chats[id]).filter((c): c is ChatView => Boolean(c)) : Object.values(live.chats);
    return pool.filter(matches).sort((a, b) => b.last_message_at.localeCompare(a.last_message_at) || b.id.localeCompare(a.id));
  }, [live.chats, line, filter, searchIds, search]);

  const failedChats = useMemo(() => new Set(Object.values(live.pending).filter((p) => p.state === 'failed').map((p) => p.chatId)), [live.pending]);
  const q = (extra: Record<string, string>) => {
    const p = new URLSearchParams();
    if (line) p.set('line', line);
    if (filter !== 'all') p.set('view', filter);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    const s = p.toString();
    return s ? `?${s}` : '';
  };

  // J/K move through the list, Enter opens, / focuses search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (e.key !== 'j' && e.key !== 'k') return;
      const links = [...(listRef.current?.querySelectorAll<HTMLAnchorElement>('a[data-chat-row]') ?? [])];
      if (links.length === 0) return;
      const current = links.findIndex((a) => a === document.activeElement || a.getAttribute('aria-current') === 'page');
      const next = e.key === 'j' ? Math.min(links.length - 1, current + 1) : Math.max(0, current - 1);
      links[next]?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const lineName = line ? live.lines.find((l) => l.id === line) : null;
  // Message hits show even when no chat name or number matches.
  const hits = search.trim() ? messageHits.filter((m) => m.chat_id) : [];

  return (
    <>
      <div className={styles.listHead}>
        <div className={styles.listTitleRow}>
          <h1 className={styles.listTitle}>{lineName ? lineLabel(lineName) : 'Inbox'}</h1>
          <Link href={`/new${line ? `?line=${line}` : ''}`} className={ui.icon} aria-label="New conversation" title="New conversation">
            <IconPlus />
          </Link>
        </div>
        <div className={styles.lineSelect}>
          <label style={{ flex: 1 }}>
          <span className="visually-hidden">Line</span>
          <select className={ui.input} value={line ?? ''} onChange={(e) => router.push(`/inbox${e.target.value ? `?line=${e.target.value}` : ''}`)}>
            <option value="">All lines</option>
            {live.lines.map((l) => (
              <option key={l.id} value={l.id}>
                {lineLabel(l)}
                {l.unread ? ` (${l.unread})` : ''}
              </option>
            ))}
          </select>
          </label>
          {line && (
            <Link href={`/lines/${line}`} className={ui.button}>
              Line details
            </Link>
          )}
        </div>
        <div className={styles.search}>
          <IconSearch />
          <input
            ref={searchRef}
            className={ui.input}
            type="search"
            placeholder="Search names and numbers"
            aria-label="Search conversations"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (setSearch(''), e.currentTarget.blur())}
          />
        </div>
        <div className={styles.filters} role="group" aria-label="Filter">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" className={styles.filter} aria-pressed={filter === f.id} onClick={() => router.push(`/inbox${selectedChat ? `/${selectedChat}` : ''}${qFor(line, f.id)}`)}>
              {f.label}
            </button>
          ))}
        </div>
      </div>
      {state === 'loading' && rows.length === 0 ? (
        <div aria-busy="true" aria-label="Loading conversations">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className={`${ui.skeleton} ${styles.skeletonRow}`} />
          ))}
        </div>
      ) : state === 'error' && rows.length === 0 ? (
        <EmptyState title="Couldn't load the conversations" action={{ label: 'Try again', onClick: () => void load(null) }} />
      ) : rows.length === 0 && hits.length === 0 ? (
        <EmptyState title={search || filter !== 'all' ? 'No conversation matches' : 'No conversations yet'} />
      ) : (
        <ul className={styles.rows} ref={listRef} aria-label="Conversation list">
          {rows.length === 0 && <li className={`${styles.listFoot} ${ui.muted} ${ui.small}`}>No conversation name or number matches.</li>}
          {rows.map((chat) => (
            <ChatRow key={chat.id} chat={chat} href={`/inbox/${chat.id}${q({})}`} selected={chat.id === selectedChat} notDelivered={failedChats.has(chat.id)} />
          ))}
          {cursor && !search.trim() && (
            <li className={styles.listFoot}>
              <button type="button" className={ui.button} onClick={() => void load(cursor)}>
                Load older
              </button>
            </li>
          )}
          {hits.length > 0 && (
            <li className={styles.results} aria-label="Messages found">
              <div className={styles.resultsTitle}>Messages stored by this inbox</div>
              {hits.map((m) => {
                const c = live.chats[m.chat_id!];
                return (
                  <Link key={m.id} className={styles.result} href={`/inbox/${m.chat_id}${q({})}`} data-search-hit>
                    {c && <span className={`${ui.xs} ${ui.muted}`} style={{ display: 'block' }}>{chatName(c)}</span>}
                    {shown(m.body ?? '')}
                  </Link>
                );
              })}
            </li>
          )}
        </ul>
      )}
    </>
  );
}

function qFor(line: string | null, filter: Filter): string {
  const p = new URLSearchParams();
  if (line) p.set('line', line);
  if (filter !== 'all') p.set('view', filter);
  const s = p.toString();
  return s ? `?${s}` : '';
}
