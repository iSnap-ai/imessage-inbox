import { useSyncExternalStore } from 'react';

/**
 * `next/navigation` for the built UI (kit/ui). The components use only
 * `useRouter().push`, `useRouter().replace` and `useSearchParams()`.
 *
 * `history.pushState` never fires `popstate`, so push and replace dispatch a
 * `locationchange` event; the route and the query are read through
 * `useSyncExternalStore`, subscribed to both events.
 */
export const LOCATION_CHANGE = 'locationchange';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  window.addEventListener(LOCATION_CHANGE, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(LOCATION_CHANGE, onChange);
  };
}

export function navigate(href: string, replace = false): void {
  const url = new URL(href, window.location.href);
  if (url.origin !== window.location.origin) {
    window.location.assign(url.href);
    return;
  }
  if (replace) window.history.replaceState(null, '', url.href);
  else window.history.pushState(null, '', url.href);
  window.dispatchEvent(new Event(LOCATION_CHANGE));
}

const router = {
  push: (href: string) => navigate(href),
  replace: (href: string) => navigate(href, true),
};

export function useRouter(): typeof router {
  return router;
}

/** The current pathname, kept in step with push, replace and the back button. */
export function usePathname(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

let cachedSearch: string | null = null;
let cachedParams = new URLSearchParams();

function readParams(): URLSearchParams {
  const search = window.location.search;
  if (search !== cachedSearch) {
    cachedSearch = search;
    cachedParams = new URLSearchParams(search);
  }
  return cachedParams;
}

export function useSearchParams(): URLSearchParams {
  return useSyncExternalStore(subscribe, readParams);
}
