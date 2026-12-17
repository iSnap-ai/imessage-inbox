/**
 * The vCard the demo builds for a shared contact card (O6). The demo's other
 * files (a PNG, a PDF and a CAF voice note) are placeholders committed in
 * kit/demo/files.
 */

/** A vCard for the demo contact-card feature (O6). */
export function vcard(card: { first_name: string; last_name?: string; phone_numbers?: string[]; emails?: string[]; organization?: string }): Uint8Array {
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `N:${card.last_name ?? ''};${card.first_name};;;`, `FN:${[card.first_name, card.last_name].filter(Boolean).join(' ')}`];
  for (const p of card.phone_numbers ?? []) lines.push(`TEL:${p}`);
  for (const e of card.emails ?? []) lines.push(`EMAIL:${e}`);
  if (card.organization) lines.push(`ORG:${card.organization}`);
  lines.push('END:VCARD');
  return new Uint8Array(Buffer.from(lines.join('\r\n') + '\r\n', 'utf8'));
}
