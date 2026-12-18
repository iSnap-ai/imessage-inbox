// Serves the built UI (kit/ui) the way every other version of the inbox
// does, in front of this app's own server, so the build and the ports' rules
// are tested here first (kit/PORTING.md P-23 to P-26):
//   npm run build && node scripts/serve-spa.mjs      (listens on PORT, default 3000)
// It starts `next start` on a free loopback port with the same environment,
// serves kit/ui/assets/* and kit/ui/index.html itself with the ports' headers,
// and forwards every other request to Next as a stream (no buffering, so the
// live channel works). Next still runs every access check (proxy.ts): a page
// path is answered with index.html only when Next would serve the page.
import { spawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join, extname, normalize } from 'node:path';

const UI = join(import.meta.dirname, '..', 'kit', 'ui');
const PORT = Number(process.env.PORT ?? 3000);
const SITE = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const PAGE = /^\/(inbox(\/.*)?|new|lines\/[^/]+|login|settings|settings\/webhooks)$/;

const free = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const nextPort = await free();
// Its own process group, so stopping serve-spa stops Next and the wrapper's child too.
const next = spawn(process.execPath, [join(import.meta.dirname, 'next.mjs'), 'start', '-p', String(nextPort), '-H', '127.0.0.1'], { stdio: 'inherit', detached: true, env: { ...process.env, PORT: String(nextPort) } });
const stopNext = (sig) => { try { process.kill(-next.pid, sig); } catch { /* gone */ } };
next.on('exit', (code) => process.exit(code ?? 1));
process.on('exit', () => stopNext('SIGTERM'));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0));

function send(res, status, headers, body) {
  res.writeHead(status, { ...headers, ...SITE });
  res.end(res.req.method === 'HEAD' ? undefined : body);
}

function asset(req, res, path) {
  const file = normalize(join(UI, path));
  let stat = null;
  try { stat = file.startsWith(join(UI, 'assets') + '/') ? statSync(file) : null; } catch { /* missing */ }
  if (!stat?.isFile()) return send(res, 404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }, 'Not found');
  send(res, 200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable', 'content-length': stat.size }, readFileSync(file));
}

createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path.startsWith('/assets/') && ['GET', 'HEAD'].includes(req.method)) return asset(req, res, path);
  const forward = path === '/' || path.startsWith('/api/');
  const up = request({ host: '127.0.0.1', port: nextPort, method: req.method, path: req.url, headers: req.headers }, (u) => {
    if (!forward && (u.statusCode < 300 || u.statusCode === 404)) {
      u.resume(); // Next would serve this path: answer with the UI, or 404 outside the page paths.
      return PAGE.test(path) && u.statusCode < 300
        ? send(res, 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }, readFileSync(join(UI, 'index.html')))
        : send(res, 404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }, 'Not found');
    }
    const headers = { ...u.headers };
    delete headers['transfer-encoding'];
    res.writeHead(u.statusCode, path.startsWith('/api/files/') ? headers : { ...headers, ...SITE });
    res.flushHeaders();
    u.pipe(res);
  });
  up.on('error', () => (res.headersSent ? res.destroy() : send(res, 502, { 'content-type': 'text/plain; charset=utf-8' }, 'Bad gateway')));
  res.on('close', () => up.destroy());
  req.pipe(up);
}).listen(PORT, '127.0.0.1', () => console.log(`serve-spa: kit/ui on http://127.0.0.1:${PORT}, Next on ${nextPort}`));
