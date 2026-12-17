/**
 * Writes kit/vectors/*.json by running the reference code with fixed inputs
 * (and, for the store and pipeline, a fixed clock). The reference's unit
 * tests replay every file (tests/unit/kit-vectors.test.ts).
 *
 * Usage: npm run kit:vectors   (then git diff --exit-code kit/vectors)
 */
import { mkdirSync, writeFileSync } from 'node:fs';

// Demo mode, as the conformance runner starts it. Set before any app module loads.
Object.assign(process.env, { INBOX_MODE: 'demo', DEMO_AUTOPLAY: 'false', DEMO_SEED: '1', DEMO_FAIL_RATE: '0', DEMO_SPEED: '3', APP_PASSWORD: '', NODE_ENV: 'test' });
delete process.env.INBOX_DATA_DIR;

const { webhookVectors } = await import('./kit/vectors/webhook');
const { sseVectors } = await import('./kit/vectors/sse');
const { statusVectors } = await import('./kit/vectors/status');
const { phoneVectors } = await import('./kit/vectors/phone');
const { ingestVectors } = await import('./kit/vectors/ingest');
const { clientVectors } = await import('./kit/vectors/client');
const { httpVectors } = await import('./kit/vectors/http-run');

const out: Record<string, unknown> = {
  'webhook.json': webhookVectors(),
  'sse-parser.json': sseVectors(),
  'status-merge.json': statusVectors(),
  'phone.json': phoneVectors(),
  'ingest.json': await ingestVectors(),
  'isnap-client.json': await clientVectors(),
  'http-cases.json': await httpVectors(),
};
mkdirSync('kit/vectors', { recursive: true });
for (const [name, data] of Object.entries(out)) writeFileSync(`kit/vectors/${name}`, JSON.stringify(data, null, 2) + '\n');
console.log(`kit:vectors: wrote ${Object.keys(out).length} files to kit/vectors.`);
process.exit(0);
