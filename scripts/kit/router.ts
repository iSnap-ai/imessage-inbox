/**
 * Calls the reference route handlers in process, the way Next.js routes a
 * request: proxy.ts first (503, CSRF, session), then the route file whose
 * path matches (static segments before [param], [...catchAll] last). A known
 * path with a method its file does not export answers 405 with no body, as
 * Next.js does. Used to generate kit/vectors/http-cases.json and to replay it.
 *
 * Site headers (next.config.ts) are not applied here.
 */
import { readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NextRequest } from 'next/server';

type Handler = (req: Request, ctx: { params: Promise<Record<string, string | string[]>> }) => Promise<Response> | Response;
interface Route {
  segments: string[];
  file: string;
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (name === 'route.ts') yield p;
  }
}

const ROUTES: Route[] = [...walk(resolve('app/api'))].map((file) => ({ file, segments: ['api', ...dirname(relative(resolve('app/api'), file)).split('/').filter((s) => s && s !== '.')] }));

/** Next.js order: a static segment beats [param], which beats [...rest]. */
function match(path: string): { route: Route; params: Record<string, string | string[]> } | null {
  const parts = path.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  const score = (r: Route) => r.segments.map((s) => (s.startsWith('[...') ? 2 : s.startsWith('[') ? 1 : 0));
  const candidates = ROUTES.map((route) => {
    const params: Record<string, string | string[]> = {};
    for (let i = 0; i < route.segments.length; i += 1) {
      const seg = route.segments[i]!;
      if (seg.startsWith('[...')) {
        if (parts.length <= i) return null;
        params[seg.slice(4, -1)] = parts.slice(i);
        return { route, params };
      }
      if (i >= parts.length) return null;
      if (seg.startsWith('[')) params[seg.slice(1, -1)] = parts[i]!;
      else if (seg !== parts[i]) return null;
    }
    return parts.length === route.segments.length ? { route, params } : null;
  }).filter((c): c is NonNullable<typeof c> => c !== null);
  candidates.sort((a, b) => {
    const sa = score(a.route);
    const sb = score(b.route);
    for (let i = 0; i < Math.max(sa.length, sb.length); i += 1) if ((sa[i] ?? 0) !== (sb[i] ?? 0)) return (sa[i] ?? 0) - (sb[i] ?? 0);
    return 0;
  });
  return candidates[0] ?? null;
}

const modules = new Map<string, Record<string, Handler>>();
async function load(file: string): Promise<Record<string, Handler>> {
  if (!modules.has(file)) modules.set(file, (await import(pathToFileURL(file).href)) as Record<string, Handler>);
  return modules.get(file)!;
}

let proxyModule: { proxy(req: NextRequest): Promise<Response> } | null = null;

/** Sends one request through proxy.ts and the matching route handler. */
export async function route(method: string, path: string, init: { headers?: Record<string, string>; body?: BodyInit | null } = {}): Promise<Response> {
  const url = new URL(path, 'http://localhost');
  const headers = new Headers({ host: 'localhost', ...init.headers });
  proxyModule ??= (await import(pathToFileURL(resolve('proxy.ts')).href)) as typeof proxyModule;
  const gate = await proxyModule!.proxy(new NextRequest(url, { method, headers }));
  if (gate.headers.get('x-middleware-next') !== '1') return gate;
  const found = match(url.pathname);
  if (!found) return new Response(null, { status: 404 });
  const mod = await load(found.route.file);
  const fn = mod[method];
  if (typeof fn !== 'function') return new Response(null, { status: 405 });
  const req = new Request(url, { method, headers, body: init.body ?? undefined, duplex: 'half' } as RequestInit);
  return fn(req, { params: Promise.resolve(found.params) });
}
