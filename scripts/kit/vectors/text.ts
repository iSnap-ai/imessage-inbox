/** The same value with each half of a surrogate pair as U+FFFD: a version may keep the half or replace it (PORTING.md P-55), so the vectors give one form. */
export function wellFormed<T>(value: T): T {
  if (typeof value === 'string') return value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (c) => (c.length === 2 ? c : '\uFFFD')) as T;
  if (Array.isArray(value)) return value.map(wellFormed) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wellFormed(v)])) as T;
  return value;
}
