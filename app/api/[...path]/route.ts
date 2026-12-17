import { notFound } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Any /api path no route handles: the JSON error shape with 404, for every
 * method, instead of the HTML page Next.js would answer with.
 */
const answer = async (): Promise<Response> => notFound();

export const GET = answer;
export const HEAD = answer;
export const POST = answer;
export const PUT = answer;
export const PATCH = answer;
export const DELETE = answer;
export const OPTIONS = answer;
