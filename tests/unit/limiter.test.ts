import { describe, expect, it } from 'vitest';
import { Limiter } from '@/lib/backend/isnap/limiter';

describe('rate budget', () => {
  it('reserves 20 of the 60 message tokens for sends', () => {
    const t = 1_000_000;
    const l = new Limiter(() => t);
    for (let i = 0; i < 40; i += 1) l.record('messages_read');
    expect(l.canTake('messages_read')).toBe(false);
    expect(l.canTake('send')).toBe(true);
    for (let i = 0; i < 20; i += 1) l.record('send');
    expect(l.canTake('send')).toBe(false);
    expect(l.canTake('general')).toBe(true);
  });

  it('frees tokens after the rolling 60 s window', () => {
    let t = 0;
    const l = new Limiter(() => t);
    for (let i = 0; i < 100; i += 1) l.record('general');
    expect(l.canTake('general')).toBe(false);
    t = 60_001;
    expect(l.canTake('general')).toBe(true);
  });
});
