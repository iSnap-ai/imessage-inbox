import 'server-only';
import { ConfigError, type Env } from '@/lib/env';
import type { InboxBackend } from './types';
import { DemoBackend } from './demo/backend';

/** Demo mode (the default) never constructs the iSnap client. */
export function createBackend(env: Env): InboxBackend {
  if (env.mode === 'demo') return new DemoBackend(env.demo);
  throw new ConfigError('Live mode is not wired yet.');
}
