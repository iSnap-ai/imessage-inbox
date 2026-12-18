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
      'Requests to the app server in demo mode (INBOX_MODE=demo DEMO_AUTOPLAY=false DEMO_SEED=1 DEMO_FAIL_RATE=0, no APP_PASSWORD), sent in order to a freshly reset demo (POST /api/demo {"action":"reset"}). In path and in JSON bodies, {{chat:<handle>}} and {{line:<phone>}} stand for the id of the demo chat with that contact_handle (the group chat for its group handle, otherwise the 1:1 chat) and of the line with that phone_number, read from GET /api/chats and GET /api/lines. body is {json} (sent as application/json), {text} (sent as is, as application/json), both with the content-type of headers instead when it names one, {multipart} (file parts with their bytes in base64, sent as multipart/form-data; an empty list is a form with no part: the body is only the closing delimiter, --<boundary>--\r\n) or null. headers are sent as given, beside the Host header the client sends by default: no case depends on Host, so a client that cannot set it needs nothing more. In a header value, {{host}} stands for that Host header (host and port, as sent); a replay that does not put it in still gets the recorded answer. expect gives the status, the error code and issues of the JSON error body (null when the answer is not an error), and count for a JSON array answer. For the 405 case only the status counts: the body of a 405 is not part of the contract (PORTING.md P-11), so its code and issues are null here whatever it holds.',
    cases,
  };
}
