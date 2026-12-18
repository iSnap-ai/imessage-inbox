import 'server-only';
import { getRuntime } from '@/lib/runtime';
import { startJobs } from './jobs';

/**
 * Reads the configuration, opens the store and starts the jobs. Whatever
 * fails here, a setting that is refused (P-59) or a data folder that cannot
 * be written, ends the process with one line: Next.js alone would keep
 * listening and answer 500 to every request.
 */
export function start(): void {
  try {
    startJobs(getRuntime());
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'unknown error';
    console.error(`The inbox did not start. ${reason.replace(/\s+/g, ' ')}`);
    process.exit(1);
  }
}
