import { parseUrl } from './url';

/**
 * Message texts and file names come from other people. These functions
 * prepare them for the screen; each takes time in step with the length of the
 * text, so a long message never holds up the page.
 */

/** Characters that turn the direction of the text after them round, so that a link or a file name reads as another. Arabic and Hebrew need none of them. */
const DIRECTION = /[\u202A-\u202E\u2066-\u2069]/g;

/** A message text or a file name as it is shown. */
export function shown(text: string): string {
  return text.replace(DIRECTION, '');
}

const LINK = /((?:https?:\/\/|mailto:|tel:)[^\s<>"']+)/g;
const PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);
/** Punctuation at the end of a link belongs to the sentence around it. */
const SENTENCE_END = '.,!?)';

export interface TextPart {
  text: string;
  /** Set on a link: http, https, mailto or tel, as a URL parser reads it. */
  href?: string;
}

/** A message text as it is shown, in parts: plain text and links. */
export function textParts(text: string): TextPart[] {
  return shown(text)
    .split(LINK)
    .flatMap((part, i): TextPart[] => {
      if (i % 2 === 0) return part ? [{ text: part }] : [];
      let end = part.length;
      while (end > 0 && SENTENCE_END.includes(part[end - 1]!)) end -= 1;
      const link = part.slice(0, end);
      const rest = part.slice(end);
      const url = parseUrl(link);
      if (!url || !PROTOCOLS.has(url.protocol)) return [{ text: part }];
      return [{ text: link, href: url.href }, ...(rest ? [{ text: rest }] : [])];
    });
}
