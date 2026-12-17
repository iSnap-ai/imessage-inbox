/**
 * Starts the background jobs once per process (Node runtime only): the event
 * source, reconcile, refreshes and retention. See lib/sync/jobs.ts.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { getRuntime } = await import('./lib/runtime');
  const { startJobs } = await import('./lib/sync/jobs');
  startJobs(getRuntime());
}
