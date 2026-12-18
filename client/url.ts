/** Like URL.canParse, which older browsers lack: the URL, or null when the text is none. */
export function parseUrl(text: string, base?: string): URL | null {
  try {
    return new URL(text, base);
  } catch {
    return null;
  }
}

/** Where signing in leads: to `next` when that is a path of this origin, as the browser reads it (P-20), else to the inbox. */
export function afterSignIn(next: string | null, origin: string): string {
  const url = next?.startsWith('/') ? parseUrl(next, origin) : null;
  return url?.origin === origin ? url.href : '/inbox';
}
