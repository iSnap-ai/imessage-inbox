import { NextRequest } from 'next/server';
import { refusal } from '@/lib/access';
import { capBody } from '@/lib/body';
import { getRuntime } from '@/lib/runtime';
import { upload } from '@/lib/inbox';
import { AppError, handle, json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What a form adds around its file: part headers and delimiters. */
const FORM_EXTRA = 1_000_000;

/**
 * Runs the access checks before the handler and before a byte of the body is
 * read. A file does not pass proxy.ts (it says why), so every method is here.
 */
const checked = (fn: (req: Request) => Response | Promise<Response>) => async (req: Request): Promise<Response> =>
  (await refusal(new NextRequest(req.url, { method: req.method, headers: req.headers }))) ?? fn(req);

/**
 * Upload (P-33): the browser posts the file here; the server registers it
 * (POST /v1/attachments) and PUTs the bytes to upload_url, which never
 * reaches the browser. The browser then polls GET /api/attachments/{id}.
 */
export const POST = checked(
  handle(async (req: Request) => {
    const rt = getRuntime();
    const max = rt.env.maxUploadBytes + FORM_EXTRA;
    if (Number(req.headers.get('content-length') ?? 0) > max) throw new AppError(413, 'file_too_large');
    const sent = capBody(req.body, max); // a chunked body states no length
    const form = await new Response(sent.body, { headers: { 'content-type': req.headers.get('content-type') ?? '' } }).formData().catch(() => null);
    if (sent.over()) throw new AppError(413, 'file_too_large');
    const file = form?.get('file');
    if (!(file instanceof File)) throw new AppError(400, 'validation_failed', [{ path: 'file', code: 'required' }]);
    return json(await upload(rt, file), 201);
  }),
);

/** No operations: the answers Next.js gives by itself when a route has only POST, after the same checks. */
const notAllowed = checked(() => new Response(null, { status: 405 }));
const options = checked(() => new Response(null, { status: 204, headers: { Allow: 'OPTIONS, POST' } }));
export { notAllowed as GET, notAllowed as HEAD, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE, options as OPTIONS };
