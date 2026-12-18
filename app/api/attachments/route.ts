import { getRuntime } from '@/lib/runtime';
import { upload } from '@/lib/inbox';
import { AppError, handle, json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Upload (P-33): the browser posts the file here; the server registers it
 * (POST /v1/attachments) and PUTs the bytes to upload_url, which never
 * reaches the browser. The browser then polls GET /api/attachments/{id}.
 */
export const POST = handle(async (req: Request) => {
  const rt = getRuntime();
  const length = Number(req.headers.get('content-length') ?? 0);
  if (length > rt.env.maxUploadBytes + 1_000_000) throw new AppError(413, 'file_too_large');
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) throw new AppError(400, 'validation_failed', [{ path: 'file', code: 'required' }]);
  return json(await upload(rt, file), 201);
});
