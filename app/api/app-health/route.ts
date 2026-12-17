// Liveness for the container host. Makes no iSnap call.
export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json({ ok: true });
}
