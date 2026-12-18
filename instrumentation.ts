/**
 * Starts the background jobs once per process (Node runtime only): the event
 * source, reconcile, refreshes and retention. See lib/sync/start.ts.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { start } = await import('./lib/sync/start');
  start();
}
