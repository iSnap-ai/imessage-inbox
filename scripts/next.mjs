// Runs the Next.js CLI with telemetry off (spec §8), on every platform and
// with no env file. Usage: node scripts/next.mjs dev|build|start [args].
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

process.env.NEXT_TELEMETRY_DISABLED ??= '1';
const bin = createRequire(import.meta.url).resolve('next/dist/bin/next');
const child = spawn(process.execPath, [bin, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
