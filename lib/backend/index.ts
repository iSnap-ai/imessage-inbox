import 'server-only';
import type { Env } from '@/lib/env';
import type { InboxBackend } from './types';
import { DemoBackend } from './demo/backend';
import { IsnapBackend } from './isnap/backend';

/** Demo mode (the default) never constructs the iSnap client and makes no network call. */
export function createBackend(env: Env): InboxBackend {
  return env.mode === 'demo' ? new DemoBackend(env.demo) : new IsnapBackend(env);
}
