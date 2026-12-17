'use client';
import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import styles from './Shell.module.css';
import { startLive, useLive } from '@/client/live';
import { api } from '@/client/api';
import { LineSidebar } from './LineSidebar';
import { ChatList } from './ChatList';
import { Thread } from './Thread';
import { ContactPanel } from './ContactPanel';
import { NewConversation } from './NewConversation';
import { LinePanel } from './LinePanel';
import { ConnectionIndicator } from './ConnectionIndicator';
import { EmptyState } from './EmptyState';
import ui from './ui.module.css';

export type ShellView = 'thread' | 'new' | 'line';

/**
 * The three-pane shell. URL state holds the line (?line=), the view and the
 * open chat; search terms never go in a URL (spec §5.0).
 */
export function Shell({ view, chatId, lineId }: { view: ShellView; chatId?: string; lineId?: string }) {
  const live = useLive();
  const router = useRouter();
  const params = useSearchParams();
  const selectedLine = params.get('line');
  const [panelOpen, setPanelOpen] = useState(false);

  useEffect(() => startLive(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      if (e.key === 'Escape') {
        if (panelOpen) setPanelOpen(false);
        else if (view !== 'thread' || chatId) router.push(`/inbox${selectedLine ? `?line=${selectedLine}` : ''}`);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panelOpen, view, chatId, router, selectedLine]);

  const pane = view === 'thread' && !chatId ? 'list' : 'main';
  const testKey = live.app?.key_kind === 'api_test';

  return (
    <div className={styles.shell} data-pane={pane}>
      {live.app?.mode === 'demo' && (
        <div className={styles.banner} role="note">
          <strong>Demo mode: fictional data, nothing is sent.</strong>
          {chatId && (
            <button type="button" className={ui.button} onClick={() => void api.demo({ action: 'inbound', chat_id: chatId })}>
              Simulate a reply
            </button>
          )}
        </div>
      )}
      {testKey && (
        <div className={`${styles.banner} ${styles.bannerWarning}`} role="note">
          <strong>Test keys send real messages to real people.</strong>
        </div>
      )}
      <div className={styles.columns}>
        <nav className={styles.sidebar} aria-label="Lines">
          <LineSidebar selected={selectedLine} activeLineId={view === 'line' ? lineId : undefined} />
        </nav>
        <section className={styles.list} aria-label="Conversations">
          <ChatList line={selectedLine} selectedChat={chatId} />
        </section>
        <main className={styles.main}>
          {view === 'new' && <NewConversation defaultLine={selectedLine} />}
          {view === 'line' && lineId && <LinePanel lineId={lineId} />}
          {view === 'thread' && chatId && <Thread chatId={chatId} onOpenPanel={() => setPanelOpen((o) => !o)} />}
          {view === 'thread' && !chatId && <EmptyState title="Select a conversation" />}
        </main>
        {view === 'thread' && chatId && (
          <aside className={`${styles.panel} ${panelOpen ? '' : styles.panelClosed}`} aria-label="Contact">
            <ContactPanel chatId={chatId} onClose={() => setPanelOpen(false)} />
          </aside>
        )}
      </div>
      <footer className={styles.footer}>
        <ConnectionIndicator />
      </footer>
    </div>
  );
}

/** Shortcuts are inert while the person types in a field. */
export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return Boolean(t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)));
}
