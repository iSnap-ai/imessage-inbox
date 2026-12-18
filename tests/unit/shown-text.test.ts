import { describe, expect, it } from 'vitest';
import { shown, textParts } from '@/client/text';
import { afterSignIn } from '@/client/url';

describe('a message text on the screen', () => {
  const links = (text: string) => textParts(text).filter((p) => p.href);
  const whole = (text: string) => textParts(text).map((p) => p.text).join('');

  it('links http, https, mailto and tel, and leaves the punctuation of the sentence outside', () => {
    expect(textParts('See https://example.com/a?b=c, or call tel:+12025550142!')).toEqual([
      { text: 'See ' },
      { text: 'https://example.com/a?b=c', href: 'https://example.com/a?b=c' },
      { text: ',' },
      { text: ' or call ' },
      { text: 'tel:+12025550142', href: 'tel:+12025550142' },
      { text: '!' },
    ]);
    expect(links('(https://example.com/x).')).toEqual([{ text: 'https://example.com/x', href: 'https://example.com/x' }]);
    expect(links('mailto:avery@example.com')).toHaveLength(1);
    for (const text of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com', 'https://', 'https://...', 'https:// example.com', 'no link at all', '']) {
      expect(links(text), text).toEqual([]);
      expect(whole(text), text).toBe(text);
    }
  });

  it('takes time in step with the length, whatever the text is made of', () => {
    const n = 200_000;
    const long = [`https://${'.'.repeat(n)}x`, `https://a${'!'.repeat(n)}`, 'https://'.repeat(n / 8), 'mailto:'.repeat(n / 7), 'http'.repeat(n / 4), 'tel: '.repeat(n / 5), `https://a${',.'.repeat(n / 2)} `, '\u202E'.repeat(n)];
    for (const text of long) {
      const from = performance.now();
      const shownWhole = whole(text);
      expect(performance.now() - from, text.slice(0, 20)).toBeLessThan(1_500);
      expect(shownWhole).toBe(shown(text));
    }
  });

  it('has no characters that turn its direction round, in a link neither', () => {
    const text = 'Look: \u202Ehttps://example.com/moc.knab.www//:sptth \u2066and\u2069 \u202Amore\u202C';
    expect(whole(text)).toBe('Look: https://example.com/moc.knab.www//:sptth and more');
    expect(links(text)[0]).toEqual({ text: 'https://example.com/moc.knab.www//:sptth', href: 'https://example.com/moc.knab.www//:sptth' });
    expect(links('https://exa\u202Emple.com/x')[0]!.href).toBe('https://example.com/x');
    expect(shown('invoice\u202Excod.exe')).toBe('invoicexcod.exe');
    // Arabic, Hebrew, the marks they may use and emoji stay.
    for (const same of ['مرحبا بك', 'שלום \u200Fעולם', 'a\u200Eb', '👩‍👩‍👧 ok']) expect(shown(same)).toBe(same);
  });
});

describe('where signing in leads (P-20)', () => {
  const origin = 'https://inbox.example.com';

  it('to a path of this origin', () => {
    for (const [next, to] of [
      ['/inbox/chat_x', '/inbox/chat_x'],
      ['/lines/line_x?view=all#top', '/lines/line_x?view=all#top'],
      ['/', '/'],
      ['/inbox/a%20b', '/inbox/a%20b'],
      ['/inbox//elsewhere.example.com', '/inbox//elsewhere.example.com'],
    ] as const) expect(afterSignIn(next, origin), next).toBe(origin + to);
  });

  it('to the inbox for anything else', () => {
    for (const next of [null, '', 'inbox', 'https://elsewhere.example.com', 'javascript:alert(1)', '//elsewhere.example.com', '///elsewhere.example.com', '/\\elsewhere.example.com', '\\\\elsewhere.example.com', '/\t/elsewhere.example.com', '/\n/elsewhere.example.com', '/\r\\elsewhere.example.com', '\t//elsewhere.example.com', ' //elsewhere.example.com', '//', '/\\', '//elsewhere.example.com:443@inbox.example.com:x']) {
      expect(afterSignIn(next, origin), JSON.stringify(next)).toBe('/inbox');
    }
  });
});
