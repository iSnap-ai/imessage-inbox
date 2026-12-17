/**
 * Rotates the signing secret of a subscription (spec I14).
 *
 *   npm run webhook:rotate -- --id wh_... [--env-file .env.local]
 *
 * Run by a person, never by an agent. The new secret applies at once to every
 * delivery, retries and replays included. The script writes "new,old" to
 * ISNAP_WEBHOOK_SECRET so the app accepts both; until the app restarts with
 * it, deliveries get 400 (never 410) and iSnap retries them. Remove the old
 * secret after old_secret_expires_at. Not deduplicated by the API: no retries.
 */
import { APIError, ISnapClient } from '@isnap/sdk';
import { arg, loadEnv, readVar, writeVar } from './env-file';

async function main(): Promise<void> {
  const envFile = arg('env-file') ?? '.env.local';
  loadEnv(envFile);
  const id = arg('id');
  const apiKey = process.env.ISNAP_API_KEY?.trim();
  if (!apiKey) throw new Error('Set ISNAP_API_KEY (in the env file or the environment).');
  if (!id) throw new Error('Pass --id with the subscription id (see Settings › Webhooks).');
  const client = new ISnapClient({ apiKey, baseUrl: process.env.ISNAP_BASE_URL || undefined });
  try {
    const rotated = await client.webhooks.rotateSecret(id, { maxRetries: 0 });
    const old = (readVar(envFile, 'ISNAP_WEBHOOK_SECRET') ?? '').split(',')[0]?.trim();
    writeVar(envFile, 'ISNAP_WEBHOOK_SECRET', old ? `${rotated.secret},${old}` : rotated.secret);
    console.log(`Rotated. The new secret is in ${envFile} (not shown), before the old one. Restart the app now; remove the old secret after ${rotated.old_secret_expires_at}.`);
  } catch (err) {
    if (err instanceof APIError) throw new Error(`iSnap refused: ${err.code} (request ${err.requestId}).`);
    throw new Error('No answer from iSnap. The secret may have been rotated: check Settings › Webhooks before running again.');
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'Failed.');
  process.exit(1);
});
