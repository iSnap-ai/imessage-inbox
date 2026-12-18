/**
 * kit/vectors/phone.json: handles as lib/phone.ts reads them (libphonenumber,
 * default region US, a number that is valid or possible).
 */
import { isDemoNumber, isEmail, isPhone, normalizeHandle } from '@/lib/phone';

export function runPhone(input: string) {
  return { normalized: normalizeHandle(input), is_email: isEmail(input), is_phone: isPhone(input), is_demo: isDemoNumber(input) };
}

export function phoneVectors() {
  const inputs = [
    '+12025550110',
    '2025550110',
    '12025550110',
    '(202) 555-0110',
    '202-555-0110',
    '202.555.0110',
    '1 202 555 0110',
    '+1 (202) 555-0110',
    '  +12025550110  ',
    '+1-202-555-0199',
    '+12025550100',
    '+12025550200',
    '+1202555011',
    '+120255501100',
    '555-0110',
    '5550110',
    '12345',
    '+1',
    '',
    '   ',
    'abc',
    'tel:+12025550110',
    '+1 202 555 0110 ext. 12',
    '0012025550110',
    'finley@example.com',
    'Finley@Example.COM',
    '  finley@example.com  ',
    'finley@example',
    'finley at example.com',
    '@example.com',
  ];
  return {
    note:
      'Handles as the reference reads them with libphonenumber, default region US. Possible means possible as a whole number: libphonenumber-js isPossible(); in Google\'s libphonenumber (Java, C#, PHP, Python ports) isPossibleNumberWithReason() == IS_POSSIBLE, not IS_POSSIBLE_LOCAL_ONLY, which its isPossibleNumber() also accepts (555-0110 is possible only locally: not a phone). Read that way, both libraries give every answer below. normalized: E.164 for a number that is valid or possible, lowercase for an email, the trimmed input otherwise. is_phone: a number iSnap can send to (not an email; valid or possible). is_email: one @ with text on both sides and a dot after it, no spaces. is_demo: the normalized handle is in +1 202 555-0100 to 0199.',
    cases: inputs.map((input) => ({ input, ...runPhone(input) })),
  };
}
