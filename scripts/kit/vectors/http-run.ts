/** Resets the demo through its own route, then runs every HTTP case in order. */
import { route } from '../router';
import { httpCaseList, runHttpCase, type HttpCase } from './http';

export async function resetDemo(): Promise<void> {
  const res = await route('POST', '/api/demo', { headers: { origin: 'http://localhost', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'reset' }) });
  if (res.status !== 200) throw new Error(`demo reset answered ${res.status}`);
}

export async function httpVectors() {
  await resetDemo();
  const cases: HttpCase[] = [];
  for (const c of httpCaseList()) cases.push({ ...c, expect: await runHttpCase(c) });
  return {
    note:
      'Requests to the app server in demo mode (INBOX_MODE=demo DEMO_AUTOPLAY=false DEMO_SEED=1 DEMO_FAIL_RATE=0, no APP_PASSWORD), sent in order to a freshly reset demo (POST /api/demo {"action":"reset"}). In path and in JSON bodies, {{chat:<handle>}} and {{line:<phone>}} stand for the id of the demo chat with that contact_handle (the group chat for its group handle, otherwise the 1:1 chat) and of the line with that phone_number, read from GET /api/chats and GET /api/lines. body is {json} (sent as application/json), {text} (sent as is, as application/json), {multipart} (form fields with file bytes in base64) or null. headers come on top of Host: localhost (Origin values name that host). expect gives the status, the error code and issues of the JSON error body (null when the answer is not an error), and count for a JSON array answer.',
    cases,
  };
}
