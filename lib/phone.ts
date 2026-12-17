import { parsePhoneNumberFromString } from 'libphonenumber-js';

/**
 * Handles (spec §3). iSnap reads a number without a country code as a US
 * number; emails are compared lowercased. Inbound `from` is stored as the
 * device reports it, so comparisons always go through `normalizeHandle`.
 */
export function isEmail(handle: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(handle.trim());
}

/** E.164 for a phone number, lowercase for an email, the trimmed input otherwise. */
export function normalizeHandle(handle: string): string {
  const trimmed = handle.trim();
  if (isEmail(trimmed)) return trimmed.toLowerCase();
  const parsed = parsePhoneNumberFromString(trimmed, 'US');
  return parsed?.isValid() || parsed?.isPossible() ? parsed.number : trimmed;
}

/** A phone number iSnap can send to (E.164 after normalization). */
export function isPhone(handle: string): boolean {
  if (isEmail(handle)) return false;
  const parsed = parsePhoneNumberFromString(handle.trim(), 'US');
  return Boolean(parsed && (parsed.isValid() || parsed.isPossible()));
}

export function isE164(handle: string): boolean {
  return /^\+[1-9]\d{6,14}$/.test(handle);
}

/** For display: "(202) 555-0123" for US numbers, international format otherwise. */
export function formatHandle(handle: string): string {
  if (!handle) return '';
  if (isEmail(handle)) return handle;
  const parsed = parsePhoneNumberFromString(handle, 'US');
  if (!parsed) return handle;
  return parsed.country === 'US' ? parsed.formatNational() : parsed.formatInternational();
}

/** The fictional demo range +1 202 555-0100 to 0199 (spec §8). */
export function isDemoNumber(handle: string): boolean {
  return /^\+120255501\d\d$/.test(normalizeHandle(handle));
}
