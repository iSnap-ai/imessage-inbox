import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import '@/styles/theme.css';
import '@/app/globals.css';
import { Shell } from '@/components/Shell';
import { LoginForm } from '@/components/LoginForm';
import { SettingsView } from '@/components/SettingsView';
import { WebhooksView } from '@/components/WebhooksView';
import { navigate, usePathname } from './shims/navigation';

/**
 * The built UI (kit/ui): the same components as the Next.js pages in app/,
 * routed in the browser. Every server serves index.html at the page paths of
 * kit/PORTING.md (P-25) and answers `/` with 307 to /inbox (P-26).
 *
 * A chat or line id is the path segment as it stands in the address, never
 * decoded: it goes into the path of an API call, where a decoded slash would
 * name another route. Ids hold nothing that needs an escape.
 */
function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, true), [to]);
  return null;
}

function Page({ path }: { path: string }) {
  const parts = path.split('/').slice(1);
  // /inbox, /inbox/{chatId} and deeper: the first segment is the chat ([[...chat]]).
  if (parts[0] === 'inbox') return <Shell view="thread" chatId={parts[1] || undefined} />;
  if (path === '/new') return <Shell view="new" />;
  if (parts[0] === 'lines' && parts.length === 2 && parts[1]) return <Shell view="line" lineId={parts[1]} />;
  if (path === '/login') return <LoginForm />;
  if (path === '/settings') return <SettingsView />;
  if (path === '/settings/webhooks') return <WebhooksView />;
  if (path === '/') return <Redirect to="/inbox" />;
  return (
    <main style={{ padding: 24 }}>
      <h1>Not found</h1>
    </main>
  );
}

function App() {
  const path = usePathname();
  // Keyed by path: like the Next.js pages, a new path mounts a new page; a new query does not.
  return <Page key={path} path={path} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
