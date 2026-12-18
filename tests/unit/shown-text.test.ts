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
    const long = [`https://${'.'.repeat(n)}x`, `https://a${'!'.repeat(n)}`, 'https://'.repeat(n / 8), 'mailto:'.repeat(n / 7), 'http'.repeat(n / 4), 'tel: '.repeat(n / 5), `https://a${',.'.repeat(n / 2)} `, '\u202E'.repeat(n), `https://a${'(['.repeat(n / 2)}`, `https://a${')]}'.repeat(n / 3)}`, `\u202A${'1'.repeat(n)}`, '\u202A1'.repeat(n / 2), `\u202A${'1 '.repeat(n / 2)}\u202C`, 'hotel:'.repeat(n / 6)];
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
    expect(shown('\u202A+1 202 555 0142 call\u202C')).toBe('+1 202 555 0142 call'); // not a number alone
    expect(shown('\u202E+1 202 555 0142\u202C')).toBe('+1 202 555 0142'); // this one turns the number itself round
    expect(shown('\u202A+1 202 555 0142')).toBe('+1 202 555 0142'); // the pair has no end
    // Arabic, Hebrew, the marks they may use and emoji stay.
    for (const same of ['مرحبا بك', 'שלום \u200Fעולם', 'a\u200Eb', '👩‍👩‍👧 ok']) expect(shown(same)).toBe(same);
  });
});

describe('a phone number that was copied with its direction', () => {
  const pair = (n: string) => `\u2066${n}\u2069`;

  it('keeps a closed pair around it, so it reads in order inside an Arabic or Hebrew text', () => {
    for (const n of ['+1 202 555 0142', '(202) 555-0142', '+1 (202) 555-0142', '202.555.0142', '+1\u2011202\u2011555\u20110142']) {
      for (const [open, close] of ['\u202A\u202C', '\u202D\u202C', '\u2066\u2069']) {
        expect(shown(`اتصل ${open}${n}${close} اليوم`), n).toBe(`اتصل ${pair(n)} اليوم`);
        expect(shown(`התקשר ${open}${n}${close} היום`), n).toBe(`התקשר ${pair(n)} היום`);
      }
    }
  });

  it('is a plain part of an address it stands in', () => {
    for (const [open, close] of ['\u202A\u202C', '\u202D\u202C', '\u2066\u2069']) {
      expect(textParts(`https://wa.me/${open}+12025550142${close}`)).toEqual([{ text: 'https://wa.me/+12025550142', href: 'https://wa.me/+12025550142' }]);
      expect(textParts(`tel:${open}+12025550142${close}`)).toEqual([{ text: 'tel:+12025550142', href: 'tel:+12025550142' }]);
    }
  });
});

describe('where a link begins and ends', () => {
  const only = (text: string) => textParts(text).filter((p) => p.href).map((p) => p.href);
  const whole = (text: string) => textParts(text).map((p) => p.text).join('');

  it('mailto: and tel: start a word, an address may follow anything', () => {
    expect(textParts('Hotel:https://example.com/x')).toEqual([{ text: 'Hotel:' }, { text: 'https://example.com/x', href: 'https://example.com/x' }]);
    for (const text of ['hotel:Marriott', 'motel:5pm', 'notmailto:avery@example.com']) expect(textParts(text)).toEqual([{ text }]);
    expect(only('seehttps://example.com/')).toEqual(['https://example.com/']);
    expect(only('（https://example.com/ (tel:+12025550142)')).toEqual(['https://example.com/', 'tel:+12025550142']);
  });

  it('a bracket that was opened inside the address stays, one that was opened before it does not', () => {
    for (const address of ['https://example.com/Paris_(Texas)', 'https://example.com/a[1]', 'https://example.com/{id}', 'https://example.com/(a)(b)']) {
      expect(textParts(address).map((p) => p.text), address).toEqual([address]);
      expect(textParts(`(${address}).`).map((p) => p.text), address).toEqual(['(', address, ').']);
    }
    expect(textParts('[https://example.com/]').map((p) => p.text)).toEqual(['[', 'https://example.com/', ']']);
    expect(textParts('{https://example.com/}').map((p) => p.text)).toEqual(['{', 'https://example.com/', '}']);
    expect(textParts('https://example.com/a)b)').map((p) => p.text)).toEqual(['https://example.com/a)b', ')']);
  });

  it(';, : and * end a sentence too', () => {
    for (const [text, rest] of [['https://example.com; then', ';'], ['https://example.com: this', ':'], ['*https://example.com*', '*'], ['https://example.com?!*;:,.', '?!*;:,.']] as const) {
      expect(only(text), text).toEqual(['https://example.com/']);
      expect(textParts(text).some((p) => p.text.startsWith(rest)), text).toBe(true);
      expect(whole(text), text).toBe(text);
    }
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
