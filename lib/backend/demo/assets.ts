import { deflateSync } from 'node:zlib';

/**
 * Generated placeholder files for the demo (spec §8: no real photos). The
 * image is drawn here, the PDF is a one-page text document, and the voice
 * note is a stand-in with the `audio/x-caf` type iSnap uses for inbound voice
 * (it is not a playable recording: browsers other than Safari cannot play
 * CAF anyway, which is why the player always offers a download).
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([len, typeAndData, crc]);
}

/** A 480×300 "floor plan": soft background, a few rooms drawn as rectangles. */
export function placeholderPng(width = 480, height = 300): Uint8Array {
  const rooms = [
    [30, 30, 210, 150],
    [240, 30, 450, 150],
    [30, 170, 300, 270],
    [320, 170, 450, 270],
  ];
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      let r = 236 - Math.floor((y / height) * 20);
      let g = 240 - Math.floor((y / height) * 14);
      let b = 247;
      for (const [x0, y0, x1, y1] of rooms) {
        const inside = x >= x0! && x <= x1! && y >= y0! && y <= y1!;
        const edge = inside && (x - x0! < 3 || x1! - x < 3 || y - y0! < 3 || y1! - y < 3);
        if (edge) [r, g, b] = [70, 98, 160];
        else if (inside) [r, g, b] = [250, 251, 253];
      }
      const i = row + 1 + x * 3;
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', new Uint8Array()),
    ]),
  );
}

/** A minimal one-page PDF with one line of text. */
export function placeholderPdf(text = 'Demo form: fictional data'): Uint8Array {
  const stream = `BT /F1 18 Tf 72 720 Td (${text.replace(/[()\\]/g, '')}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, 'latin1'));
}

/** A stand-in for an inbound voice note: a CAF header and silence. */
export function placeholderCaf(): Uint8Array {
  const header = Buffer.from('caff\x00\x01\x00\x00', 'latin1');
  return new Uint8Array(Buffer.concat([header, Buffer.alloc(2048)]));
}

/** A vCard for the demo contact-card feature (O6). */
export function vcard(card: { first_name: string; last_name?: string; phone_numbers?: string[]; emails?: string[]; organization?: string }): Uint8Array {
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `N:${card.last_name ?? ''};${card.first_name};;;`, `FN:${[card.first_name, card.last_name].filter(Boolean).join(' ')}`];
  for (const p of card.phone_numbers ?? []) lines.push(`TEL:${p}`);
  for (const e of card.emails ?? []) lines.push(`EMAIL:${e}`);
  if (card.organization) lines.push(`ORG:${card.organization}`);
  lines.push('END:VCARD');
  return new Uint8Array(Buffer.from(lines.join('\r\n') + '\r\n', 'utf8'));
}
