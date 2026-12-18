import { getRuntime } from '@/lib/runtime';
import { lines, updateLine } from '@/lib/inbox';
import { AppError, checkFields, handle, json, readJson, type Ctx } from '@/lib/http';
import type { LinePatchRequest } from '@/lib/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handle(async (_req: Request, { params }: Ctx<{ id: string }>) => {
  const { id } = await params;
  const line = lines(getRuntime()).find((l) => l.id === id);
  if (!line) throw new AppError(404, 'not_found');
  return json(line);
});

/** owned_since (I13, local) and the line label (O18, PATCH /v1/lines/{id} metadata). */
export const PATCH = handle(async (req: Request, { params }: Ctx<{ id: string }>) => {
  const { id } = await params;
  const body = await readJson<LinePatchRequest>(req);
  checkFields(body as Record<string, unknown>, { owned_since: 'string', label: 'string' });
  return json(await updateLine(getRuntime(), id, body));
});
