/**
 * Creates the iSnap webhook subscription for this inbox (spec I14).
 *
 *   npm run webhook:create -- --url https://inbox.example.com/api/webhooks/isnap [--env-file .env.local]
 *
 * Run by a person, never by an agent (AGENTS.md). It:
 * 1. lists the subscriptions and refuses if the URL already has one;
 * 2. creates it with { maxRetries: 0 }: the API does not deduplicate this call,
 *    so a retry after a lost response would create a second subscription;
 * 3. writes the signing secret (shown only once) straight into the env file,
 *    mode 0600, and never prints it.
 * On a lost response it lists again before saying anything.
 */
import { APIConnectionError, APIError, ISnapClient, type CreateWebhookBody } from '@isnap/sdk';
import { arg, loadEnv, writeVar } from './env-file';

const EVENTS: CreateWebhookBody['events'] = ['message.*', 'reaction.*', 'typing_indicator.*', 'line.*', 'binding.released', 'pre_order.fulfilled', 'pool.member_added'];

async function main(): Promise<void> {
  const envFile = arg('env-file') ?? '.env.local';
  loadEnv(envFile);
  const url = arg('url');
  const apiKey = process.env.ISNAP_API_KEY?.trim();
  if (!apiKey) throw new Error('Set ISNAP_API_KEY (in the env file or the environment).');
  if (!url || !url.startsWith('https://') || /localhost|127\.0\.0\.1/.test(url)) {
    throw new Error('--url must be a public https URL ending in /api/webhooks/isnap. iSnap refuses localhost (ssrf_blocked); use the event stream or `isnap listen` in development.');
  }
  const client = new ISnapClient({ apiKey, baseUrl: process.env.ISNAP_BASE_URL || undefined });
  const lineIds = (process.env.ISNAP_LINE_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

  const existing = await client.webhooks.list();
  if (existing.webhooks.some((w) => w.url === url)) throw new Error('A subscription for this URL already exists. Rotate its secret with npm run webhook:rotate.');

  try {
    const created = await client.webhooks.create({ url, events: EVENTS, ...(lineIds.length ? { line_ids: lineIds } : {}) }, { maxRetries: 0 });
    if (!created.secret) throw new Error('The API returned no secret.');
    writeVar(envFile, 'ISNAP_WEBHOOK_SECRET', created.secret);
    writeVar(envFile, 'ISNAP_EVENTS', 'webhook');
    console.log(`Created subscription ${created.id}. Its secret is in ${envFile} (not shown). Restart the app.`);
  } catch (err) {
    if (err instanceof APIConnectionError) {
      const again = await client.webhooks.list().catch(() => null);
      const made = again?.webhooks.find((w) => w.url === url);
      if (made) throw new Error(`The response was lost but subscription ${made.id} exists. Its secret cannot be read again: run npm run webhook:rotate -- --id ${made.id}.`);
      throw new Error('No answer from iSnap and no subscription was created. Run the script again.');
    }
    if (err instanceof APIError) throw new Error(`iSnap refused: ${err.code} (request ${err.requestId}).`);
    throw err;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'Failed.');
  process.exit(1);
});
