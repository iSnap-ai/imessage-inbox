'use client';
/**
 * Drafts, one per chat, in localStorage (spec §5.0). They can hold personal
 * data, so sign-out clears them.
 */
const PREFIX = 'inbox:draft:';

export function loadDraft(key: string): string {
  try {
    return localStorage.getItem(PREFIX + key) ?? '';
  } catch {
    return '';
  }
}

export function saveDraft(key: string, text: string): void {
  try {
    if (text) localStorage.setItem(PREFIX + key, text);
    else localStorage.removeItem(PREFIX + key);
  } catch {
    // storage full or disabled: the draft lives only in memory
  }
}

export function clearAllDrafts(): void {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
  } catch {
    // ignore
  }
}
