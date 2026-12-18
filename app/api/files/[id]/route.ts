import { getRuntime } from '@/lib/runtime';
import { openFile } from '@/lib/inbox';
import { handle, type Ctx } from '@/lib/http';
import { wholePairs } from '@/lib/text';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Types the browser may show inline. Anything else downloads: a received HTML or SVG file must never run on this origin. */
const INLINE = /^(image\/(jpeg|png|gif|webp)|video\/mp4|audio\/.+)$/;

/**
 * Download (P-24): a fresh download_url per request (valid 15 min), streamed
 * through the server. The URL is a secret while valid and never reaches the
 * browser. A 410 attachment_expired means the file is gone (72 h).
 */
export const GET = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => {
  const file = await openFile(getRuntime(), (await params).id);
  const inline = INLINE.test(file.contentType);
  const name = encodeURIComponent(wholePairs(file.filename)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const headers: Record<string, string> = {
    'Content-Type': file.contentType,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`,
  };
  if (file.size !== null) headers['Content-Length'] = String(file.size);
  return new Response(file.body, { headers });
});
