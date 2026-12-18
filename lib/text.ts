/**
 * A text cut inside an emoji ends in half a surrogate pair, which UTF-8 and a
 * URL cannot hold: each half becomes U+FFFD (kit/PORTING.md P-55).
 */
export function wholePairs(text: string): string {
  return text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (c) => (c.length === 2 ? c : '\uFFFD'));
}
