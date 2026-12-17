/**
 * Seeded randomness and fake ids in iSnap's formats (spec §8): `line_`,
 * `chat_`, `msg_`, `att_` and `evt_` plus 25 letters or digits, and a 32-hex
 * `trace_id`. DEMO_SEED makes every run the same.
 */
export type Rng = () => number;

/** mulberry32: small, fast, good enough for a demo. */
export function createRng(seed: number): Rng {
  let a = (Math.floor(seed) || 1) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789';
const HEX = '0123456789abcdef';

export class IdMaker {
  constructor(private readonly rng: Rng) {}

  private chars(alphabet: string, n: number): string {
    let out = '';
    for (let i = 0; i < n; i += 1) out += alphabet[Math.floor(this.rng() * alphabet.length)];
    return out;
  }

  id(prefix: 'line' | 'chat' | 'msg' | 'att' | 'evt' | 'rxn' | 'wh' | 'dlv'): string {
    return `${prefix}_${this.chars(ALNUM, 25)}`;
  }

  traceId(): string {
    return this.chars(HEX, 32);
  }
}
