import { parseUrl } from './url';

/**
 * Message texts and file names come from other people. These functions
 * prepare them for the screen; each takes time in step with the length of the
 * text, so a long message never holds up the page.
 */

/** Characters that turn the direction of the text after them round, so that a link or a file name reads as another. */
const DIRECTION = /[\u202A-\u202E\u2066-\u2069]/g;
/**
 * The same, but first a pair of them around a number and nothing else. Phones
 * wrap a copied number so: inside an Arabic or Hebrew text its groups would
 * stand in reverse order without the pair.
 */
const NUMBER_OR_DIRECTION = /[\u202A\u202D\u2066]([+(]?\d[\d\s()./\u2010\u2011-]*)[\u202C\u2069]|[\u202A-\u202E\u2066-\u2069]/g;

/** A message text or a file name as it is shown: a wrapped number keeps a pair that ends where it ends, every other direction character goes. */
export function shown(text: string): string {
  return text.replace(NUMBER_OR_DIRECTION, (_, number?: string) => (number ? `\u2066${number}\u2069` : ''));
}

/** mailto: and tel: start a word ("Hotel:" holds no link); an address may follow anything. */
const LINK = /((?:https?:\/\/|\b(?:mailto:|tel:))[^\s<>"']+)/g;
const PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);
/** Punctuation at the end of a link belongs to the sentence around it. */
const SENTENCE_END = '.,;:!?*';
const OPENING = new Map([['(', ')'], ['[', ']'], ['{', '}']]);

/**
 * Where a link ends: before the punctuation of its sentence, and before a
 * closing bracket that was opened outside the link. `Paris_(Texas)` keeps its
 * own. The brackets are counted once.
 */
function linkEnd(text: string): number {
  const unopened = new Map([[')', 0], [']', 0], ['}', 0]]);
  for (const c of text) {
    const closing = OPENING.get(c) ?? c;
    const n = unopened.get(closing);
    if (n !== undefined) unopened.set(closing, n + (closing === c ? 1 : -1));
  }
  let end = text.length;
  for (; end > 0; end -= 1) {
    const c = text[end - 1]!;
    const n = unopened.get(c) ?? 0;
    if (n > 0) unopened.set(c, n - 1);
    else if (!SENTENCE_END.includes(c)) break;
  }
  return end;
}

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
      const address = part.replace(DIRECTION, ''); // a number inside an address is part of it
      const end = linkEnd(address);
      const link = address.slice(0, end);
      const rest = address.slice(end);
      const url = parseUrl(link);
      if (!url || !PROTOCOLS.has(url.protocol)) return [{ text: address }];
      return [{ text: link, href: url.href }, ...(rest ? [{ text: rest }] : [])];
    });
}
