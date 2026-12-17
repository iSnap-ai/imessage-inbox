import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runWebhookCase, type WebhookCase } from '@/scripts/kit/vectors/webhook';
import { runSse, type SseCase } from '@/scripts/kit/vectors/sse';
import { runMerge, type MergeCase } from '@/scripts/kit/vectors/status';
import { runPhone } from '@/scripts/kit/vectors/phone';
import { runIngest, type IngestCase } from '@/scripts/kit/vectors/ingest';
import { runClientCase, type ClientCase } from '@/scripts/kit/vectors/client';

/**
 * The kit vectors (kit/vectors/*.json) are generated from this code by
 * npm run kit:vectors. These tests replay every case against the code, so a
 * change in behaviour fails here until the vectors are regenerated.
 */
const load = <T>(name: string): { cases: T[] } => JSON.parse(readFileSync(`kit/vectors/${name}`, 'utf8'));

describe('kit vectors', () => {
  it('webhook.json', () => {
    for (const c of load<WebhookCase>('webhook.json').cases) {
      expect(createHash('sha256').update(Buffer.from(c.body_base64, 'base64')).digest('hex'), c.name).toBe(c.body_sha256);
      expect(runWebhookCase(c), c.name).toEqual({ expect: c.expect, status: c.status, stored: c.stored });
    }
  });

  it('sse-parser.json', () => {
    for (const c of load<SseCase>('sse-parser.json').cases) {
      expect(runSse(c.chunks_base64.map((b) => new Uint8Array(Buffer.from(b, 'base64')))), c.name).toEqual(c.frames);
    }
  });

  it('status-merge.json', () => {
    for (const c of load<MergeCase>('status-merge.json').cases) expect(runMerge(c.snapshots), c.name).toEqual(c.merged);
  });

  it('phone.json', () => {
    for (const c of load<{ input: string }>('phone.json').cases) {
      const { input, ...expected } = c;
      expect(runPhone(input), input).toEqual(expected);
    }
  });

  it('ingest.json', async () => {
    for (const c of load<IngestCase>('ingest.json').cases) expect(await runIngest(c), c.name).toEqual(c.expect);
  });

  it('isnap-client.json', { timeout: 60_000 }, async () => {
    for (const c of load<ClientCase>('isnap-client.json').cases) {
      const { expect: got, measured } = await runClientCase(c);
      expect(got, c.name).toEqual(c.expect);
      measured.forEach((ms, i) => {
        expect(ms, `${c.name}: wait ${i}`).toBeGreaterThanOrEqual(c.expect.delays[i]!.min_ms - 5);
        expect(ms, `${c.name}: wait ${i}`).toBeLessThanOrEqual(c.expect.delays[i]!.max_ms + 1000);
      });
    }
  });
});
