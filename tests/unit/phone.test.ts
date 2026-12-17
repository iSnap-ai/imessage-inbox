import { describe, expect, it } from 'vitest';
import { formatHandle, isDemoNumber, isPhone, normalizeHandle } from '@/lib/phone';

describe('phone handles', () => {
  it('reads a number with no country code as a US number', () => {
    expect(normalizeHandle('(202) 555-0123')).toBe('+12025550123');
    expect(normalizeHandle('202.555.0123')).toBe('+12025550123');
    expect(normalizeHandle('+1 202 555 0123')).toBe('+12025550123');
  });
  it('lowercases emails and does not treat them as phones', () => {
    expect(normalizeHandle('Finley@Example.COM')).toBe('finley@example.com');
    expect(isPhone('finley@example.com')).toBe(false);
  });
  it('formats US numbers for display', () => {
    expect(formatHandle('+12025550123')).toBe('(202) 555-0123');
  });
  it('knows the fictional demo range', () => {
    expect(isDemoNumber('+12025550199')).toBe(true);
    expect(isDemoNumber('+12025550200')).toBe(false);
  });
});
