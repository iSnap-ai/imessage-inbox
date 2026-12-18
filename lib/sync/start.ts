import 'server-only';
import { ConfigError } from '@/lib/env';
import { getRuntime } from '@/lib/runtime';
import { startJobs } from './jobs';

/**
 * Reads the configuration and starts the jobs. A setting that is refused
 * (P-59) ends the process with one clear line: Next.js alone would keep
 * listening and answer 500 to every request.
 */
export function start(): void {
  try {
    startJobs(getRuntime());
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    console.error(`The inbox did not start. ${err.message}`);
    process.exit(1);
  }
}
