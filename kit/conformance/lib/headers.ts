/**
 * Header values compared by meaning, not as exact strings (kit/PORTING.md
 * P-5, P-23 to P-27): frameworks order Cache-Control directives their own
 * way, add `private`, or add a charset to a media type.
 */

/** The directives of a Cache-Control value: lowercased, trimmed, in no order. */
export function cacheDirectives(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/\s*=\s*/, '='))
    .filter(Boolean)
    .sort();
}

/**
 * Null when `actual` means `expected`: the same directives in any order and
 * case. A `private` that `expected` lacks is allowed when `expected` has no
 * `public` (it only narrows who may store the answer). Otherwise a sentence
 * saying what differs.
 */
export function cacheProblem(actual: string | undefined, expected: string): string | null {
  const want = cacheDirectives(expected);
  const got = cacheDirectives(actual).filter((d) => !(d === 'private' && !want.includes('private') && !want.includes('public')));
  return got.join(', ') === want.join(', ') ? null : `Cache-Control "${actual ?? ''}" does not mean "${expected}"`;
}

/** A media type split into its type (lowercased) and parameters (names lowercased, quotes removed). */
export function mediaType(value: string | undefined): { type: string; params: Map<string, string> } {
  const [type = '', ...rest] = (value ?? '').split(';');
  const params = new Map<string, string>();
  for (const p of rest) {
    const at = p.indexOf('=');
    if (at < 0) continue;
    const name = p.slice(0, at).trim().toLowerCase();
    let v = p.slice(at + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    params.set(name, name === 'charset' ? v.toLowerCase() : v);
  }
  return { type: type.trim().toLowerCase(), params };
}

/**
 * Null when the Content-Type `actual` means `expected`: the same type in any
 * case and the same parameters; a `charset=utf-8` that `expected` lacks is
 * allowed. Otherwise a sentence saying what differs.
 */
export function mediaTypeProblem(actual: string | undefined, expected: string): string | null {
  const got = mediaType(actual);
  const want = mediaType(expected);
  const extra = [...got.params].filter(([k, v]) => !want.params.has(k) && !(k === 'charset' && v === 'utf-8'));
  const missing = [...want.params].filter(([k, v]) => got.params.get(k) !== v);
  return got.type === want.type && extra.length === 0 && missing.length === 0 ? null : `Content-Type "${actual ?? ''}" does not mean "${expected}"`;
}
