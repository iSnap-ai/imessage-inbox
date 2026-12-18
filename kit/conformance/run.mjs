#!/usr/bin/env node
// Runs the conformance suite against a version of the iSnap iMessage inbox.
//
//   node kit/conformance/run.mjs --server "<command that starts the server>"
//   node kit/conformance/run.mjs --base-url http://127.0.0.1:3000 [--suite demo]
//
// Options:
//   --server <cmd>         start the server for each suite (a shell command run
//                          from the current folder; it must listen on $PORT)
//   --base-url <url>       use a server that is already running (one suite)
//   --suite <name>         demo, auth, live or all (default: all; demo with --base-url)
//   --project <name>       run only these projects (repeatable)
//   --skip-project <name>  leave these projects out (repeatable)
//   --skips <file>         the named skips (default: conformance-skips.json at
//                          the root of the repository that holds kit/)
//   --no-install           do not run npm ci or playwright install
//
// For each suite it picks free ports, starts the fake iSnap (live suite) and
// the server in its own process group with the suite's environment, waits up
// to 60 s for /api/app-health, runs Playwright with one worker, writes the
// server log to kit/conformance/test-results/<suite>/server.log, and stops
// everything. It exits non-zero when any suite fails.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, closeSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const HERE = import.meta.dirname;
const REPO = resolve(HERE, '..', '..');
const DOCS_SECRET = 'whsec_00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const FAKE_KEY = 'isnap_test_' + '0'.repeat(64);
const PASSWORD = 'conformance-pass'; // 16 characters, the fewest live mode takes
const DEMO = { INBOX_MODE: 'demo', DEMO_AUTOPLAY: 'false', DEMO_SEED: '1', DEMO_FAIL_RATE: '0', DEMO_SPEED: '3' };
const SUITES = {
  demo: { projects: ['desktop', 'mobile', 'api-schema', 'live', 'headers'], env: DEMO },
  // The auth and live suites run in production (INBOX_ENV; the reference reads NODE_ENV,
  // which next start sets), so the session cookie carries Secure.
  auth: { projects: ['auth'], env: { ...DEMO, APP_PASSWORD: PASSWORD, INBOX_ENV: 'production' }, password: true },
  // Live mode refuses to start without an APP_PASSWORD of 16 characters (P-59), so the live suite signs in too.
  live: { projects: ['live-smoke'], env: { INBOX_MODE: 'live', ISNAP_API_KEY: FAKE_KEY, ISNAP_EVENTS: 'stream', ISNAP_WEBHOOK_SECRET: DOCS_SECRET, APP_PASSWORD: PASSWORD, INBOX_ENV: 'production' }, password: true, fake: true },
};
// Settings of the inbox that must not leak in from the caller's shell.
const OWN = /^(INBOX_|ISNAP_|APP_|DEMO_|CHAT_SYNC_MAX$|CONFORMANCE_|E2E_|FAKE_ISNAP_)/;

function parse(argv) {
  const o = { projects: [], skipProjects: [], install: true };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) fail(`${a} needs a value`);
      return argv[(i += 1)];
    };
    if (a === '--server') o.server = value();
    else if (a === '--base-url') o.baseUrl = value().replace(/\/$/, '');
    else if (a === '--suite') o.suite = value();
    else if (a === '--project') o.projects.push(value());
    else if (a === '--skip-project') o.skipProjects.push(value());
    else if (a === '--skips') o.skips = resolve(value());
    else if (a === '--no-install') o.install = false;
    else fail(`unknown option ${a}`);
  }
  if (!o.server === !o.baseUrl) fail('give exactly one of --server "<cmd>" and --base-url <url>');
  o.suite ??= o.baseUrl ? 'demo' : 'all';
  if (o.suite !== 'all' && !SUITES[o.suite]) fail(`unknown suite ${o.suite}`);
  if (o.baseUrl && o.suite === 'all') fail('--base-url runs one suite: give --suite demo or --suite auth');
  if (o.baseUrl && o.suite === 'live') fail('the live suite needs --server: its server must use the fake iSnap the runner starts');
  return o;
}

function fail(message) {
  console.error(`run.mjs: ${message}`);
  process.exit(2);
}

const freePort = () =>
  new Promise((ok, ko) => {
    const s = createServer().on('error', ko).listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function install() {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  if (!existsSync(join(HERE, 'node_modules', '@playwright', 'test'))) {
    console.log('run.mjs: installing the suite (npm ci in kit/conformance)');
    if (spawnSync(npm, ['ci', '--no-audit', '--no-fund'], { cwd: HERE, stdio: 'inherit' }).status !== 0) fail('npm ci failed');
  }
  const cli = join(HERE, 'node_modules', '@playwright', 'test', 'cli.js');
  if (spawnSync(process.execPath, [cli, 'install', 'chromium'], { cwd: HERE, stdio: 'inherit' }).status !== 0) fail('playwright install chromium failed');
}

async function waitForHealth(url, server) {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (server && server.exitCode !== null) return `the server exited with code ${server.exitCode}`;
    try {
      const res = await fetch(`${url}/api/app-health`, { signal: AbortSignal.timeout(2_000) });
      if (res.ok) return null;
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  return 'no answer from /api/app-health within 60 s';
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const done = new Promise((r) => child.once('exit', r));
  const kill = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // already gone
    }
  };
  kill('SIGTERM');
  if (await Promise.race([done.then(() => true), sleep(10_000).then(() => false)])) return;
  kill('SIGKILL');
  await done;
}

async function runSuite(name, projects, o) {
  const suite = SUITES[name];
  const out = join(HERE, 'test-results', name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  let fake = null;
  let server = null;
  let dataDir = null;
  let url = o.baseUrl;
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !OWN.test(k)));
    if (o.server) {
      const port = await freePort();
      url = `http://127.0.0.1:${port}`;
      const serverEnv = { ...env, ...suite.env, PORT: String(port) };
      if (suite.fake) {
        const { startFakeIsnap } = await import('./fake-isnap/index.ts');
        // The first lines refresh is refused three times: the live suite checks the pause of P-55.
        fake = await startFakeIsnap(0, { refuseFirstLines: { times: 3, retry_after: 2 } });
        dataDir = mkdtempSync(join(tmpdir(), 'inbox-conformance-'));
        Object.assign(serverEnv, { ISNAP_BASE_URL: fake.url, INBOX_DATA_DIR: dataDir });
      }
      const log = openSync(join(out, 'server.log'), 'w');
      console.log(`\nrun.mjs: suite ${name}: starting the server on ${url}`);
      server = spawn(o.server, { shell: true, detached: true, cwd: process.cwd(), env: serverEnv, stdio: ['ignore', log, log] });
      closeSync(log);
      const problem = await waitForHealth(url, server);
      if (problem) {
        console.error(`run.mjs: suite ${name}: ${problem}. Server log: ${join(out, 'server.log')}`);
        return false;
      }
    } else {
      console.log(`\nrun.mjs: suite ${name} against ${url}`);
      const problem = await waitForHealth(url, null);
      if (problem) return console.error(`run.mjs: ${url}: ${problem}`), false;
    }
    const cli = join(HERE, 'node_modules', '@playwright', 'test', 'cli.js');
    const args = [cli, 'test', '--config', join(HERE, 'playwright.config.ts'), '--workers=1', ...projects.map((p) => `--project=${p}`)];
    const testEnv = { ...env, E2E_BASE_URL: url, CONFORMANCE_SUITE: name, CONFORMANCE_OUTPUT: join(out, 'playwright') };
    if (existsSync(o.skips)) testEnv.CONFORMANCE_SKIPS = o.skips;
    if (suite.password) testEnv.CONFORMANCE_PASSWORD = o.baseUrl ? (process.env.CONFORMANCE_PASSWORD ?? '') : PASSWORD;
    // A server this runner started is in production: check Secure. With --base-url, set CONFORMANCE_SECURE=1 to check it.
    if (o.server && suite.env.INBOX_ENV === 'production') testEnv.CONFORMANCE_SECURE = '1';
    if (fake) testEnv.FAKE_ISNAP_URL = fake.url;
    const pw = spawn(process.execPath, args, { cwd: HERE, env: testEnv, stdio: 'inherit' });
    const code = await new Promise((r) => pw.on('exit', (c) => r(c ?? 1)));
    return code === 0;
  } finally {
    await stop(server);
    await fake?.close();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  }
}

const o = parse(process.argv.slice(2));
o.skips ??= join(REPO, 'conformance-skips.json');
if (existsSync(o.skips)) {
  const list = JSON.parse(readFileSync(o.skips, 'utf8'));
  if (!Array.isArray(list) || list.some((s) => !s || typeof s.test !== 'string' || typeof s.reason !== 'string' || typeof s.kit_problem !== 'string')) {
    fail(`${o.skips} must be a list of {"test", "reason", "kit_problem"}`);
  }
  if (list.length) console.log(`run.mjs: ${list.length} named skip(s) from ${o.skips}`);
}
if (o.install) install();

const names = o.suite === 'all' ? ['demo', 'auth', 'live'] : [o.suite];
const results = [];
let interrupted = false;
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => (interrupted = true));
for (const name of names) {
  const projects = SUITES[name].projects.filter((p) => (!o.projects.length || o.projects.includes(p)) && !o.skipProjects.includes(p));
  if (!projects.length || interrupted) continue;
  results.push([name, await runSuite(name, projects, o)]);
}
if (!results.length) fail('no project left to run');
console.log(`\nrun.mjs: ${results.map(([n, ok]) => `${n} ${ok ? 'passed' : 'FAILED'}`).join(', ')}`);
process.exit(results.every(([, ok]) => ok) && !interrupted ? 0 : 1);
