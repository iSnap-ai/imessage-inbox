/**
 * The app's own server API, operation by operation: the source of
 * kit/contract/routes.json (npm run kit:contract writes it, npm run kit:check
 * fails on drift). scripts/kit-contract.ts checks this list against every
 * exported method of app/api/**\/route.ts.
 *
 * Schema names refer to kit/schemas/view.schema.json, generated from lib/view.ts.
 */

export type Body =
  | { schema: string } // a definition name
  | { array: string } // an array of a definition
  | { empty: true } // no body
  | { binary: { headers: Record<string, string> } }
  | { event_stream: string }; // text/event-stream of this definition

export interface Operation {
  id: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | '*';
  path: string;
  summary: string;
  /** Needs a session when APP_PASSWORD is set. */
  auth: boolean;
  /** Refused with 403 bad_origin from another origin (PORTING.md, CSRF). */
  csrf: boolean;
  /** Skips the 503 and session checks, the webhook receiver the CSRF check too: its own authentication, or none needed. */
  open?: boolean;
  query?: Record<string, { schema: object; note?: string }>;
  request?:
    | { json: string; optional?: boolean; note?: string }
    | { multipart: Record<string, string>; note?: string }
    | { raw: { headers: string[]; note: string } };
  responses: Record<string, Body>;
  /** Error codes this operation answers with besides the common ones. iSnap's codes pass through as well (an open set). */
  errors: string[];
  /** A feature name from AppInfo.features: the operation is optional. */
  feature?: 'archive' | 'webhook_admin';
  /** Passes iSnap's error codes and statuses through. */
  isnap?: boolean;
  notes?: string[];
}

const json = (schema: string): Body => ({ schema });
const ID = { id: { schema: { type: 'string' } } };

export const PARAMS = ID;

export const OPERATIONS: Operation[] = [
  // ── app ───────────────────────────────────────────────────────────────────
  {
    id: 'appHealth', method: 'GET', path: '/api/app-health', summary: 'Liveness. Makes no iSnap call.',
    auth: false, csrf: false, open: true, responses: { 200: json('OkResponse') }, errors: [],
  },
  {
    id: 'getApp', method: 'GET', path: '/api/app', summary: 'What the browser needs at start: the mode, the features, the lines and the connection status.',
    auth: true, csrf: false, responses: { 200: json('AppResponse') }, errors: [],
  },
  {
    id: 'getStatus', method: 'GET', path: '/api/status', summary: 'iSnap API status, and the fleet figures with fleet=1.',
    auth: true, csrf: false, query: { fleet: { schema: { enum: ['1'] }, note: 'Only "1" asks for the fleet figures; otherwise fleet is null.' } },
    responses: { 200: json('StatusResponse') }, errors: [], notes: ['A failing iSnap status call gives api {status: "unknown", version: null}; a failing fleet call gives fleet null.'],
  },
  // ── lines ─────────────────────────────────────────────────────────────────
  { id: 'listLines', method: 'GET', path: '/api/lines', summary: 'The lines, filtered by ISNAP_LINE_IDS.', auth: true, csrf: false, responses: { 200: { array: 'LineView' } }, errors: [] },
  { id: 'getLine', method: 'GET', path: '/api/lines/{id}', summary: 'One line.', auth: true, csrf: false, responses: { 200: json('LineView') }, errors: ['not_found'] },
  {
    id: 'patchLine', method: 'PATCH', path: '/api/lines/{id}', summary: 'owned_since (local) and the line label (written to iSnap as metadata.inbox_label).',
    auth: true, csrf: true, request: { json: 'LinePatchRequest' }, responses: { 200: json('LineView') },
    errors: ['invalid_json', 'not_found', 'validation_failed'], isnap: true,
    notes: ['validation_failed issues: owned_since/invalid_date, label/too_long (over 40 characters after trimming).', 'A label is trimmed; an empty label removes it.'],
  },
  { id: 'lineHealth', method: 'GET', path: '/api/lines/{id}/health', summary: 'Line health: byod, rental or not_exposed.', auth: true, csrf: false, responses: { 200: json('LineHealthView') }, errors: ['not_found'], isnap: true },
  { id: 'lineQuota', method: 'GET', path: '/api/lines/{id}/quota', summary: 'Sending limits.', auth: true, csrf: false, responses: { 200: json('QuotaView') }, errors: ['not_found'], isnap: true },
  { id: 'lineConfig', method: 'GET', path: '/api/lines/{id}/config', summary: 'Line config, read only.', auth: true, csrf: false, responses: { 200: json('LineConfigView') }, errors: ['not_found'], isnap: true },
  {
    id: 'lineQueue', method: 'GET', path: '/api/lines/{id}/queue', summary: 'Held and queued items; cancellable only on items known to be messages.',
    auth: true, csrf: false, query: { status: { schema: { enum: ['queued', 'scheduled'] }, note: 'Any other value means both.' } },
    responses: { 200: json('QueuePage') }, errors: ['not_found'], isnap: true,
  },
  { id: 'lineReport', method: 'GET', path: '/api/lines/{id}/report', summary: 'Risk report: a higher score means more risk.', auth: true, csrf: false, responses: { 200: json('LineReportView') }, errors: ['not_found'], isnap: true },
  { id: 'lineScore', method: 'GET', path: '/api/lines/{id}/score', summary: 'Risk score history (29 days back).', auth: true, csrf: false, responses: { 200: { array: 'ScorePoint' } }, errors: ['not_found'], isnap: true },
  { id: 'listAttention', method: 'GET', path: '/api/attention', summary: 'The stored GET /v1/attention answer.', auth: true, csrf: false, responses: { 200: { array: 'AttentionEntry' } }, errors: [] },
  // ── chats ─────────────────────────────────────────────────────────────────
  {
    id: 'listChats', method: 'GET', path: '/api/chats', summary: 'The conversation list from the local store, 50 per page.',
    auth: true, csrf: false,
    query: {
      line: { schema: { type: 'string' }, note: 'One line id; default: every line in ISNAP_LINE_IDS, or all.' },
      filter: { schema: { enum: ['all', 'unread', 'health'] }, note: 'Any other value means all.' },
      cursor: { schema: { type: 'string' }, note: 'next_cursor of the previous page; a malformed cursor starts at page 1.' },
    },
    responses: { 200: json('ChatPage') }, errors: [],
  },
  {
    id: 'searchChats', method: 'POST', path: '/api/chats', summary: 'The same list with a local search by name or number: the terms go in the body, never in a URL.',
    auth: true, csrf: true, request: { json: 'ChatListRequest', optional: true, note: 'A body that is missing, not JSON or not a JSON object counts as {}; one over 4,000,000 bytes is an error (P-9).' },
    responses: { 200: json('ChatPage') }, errors: ['invalid_json', 'validation_failed'], notes: ['validation_failed issue: the field of the wrong JSON type, code invalid (P-8).'],
  },
  { id: 'getChat', method: 'GET', path: '/api/chats/{id}', summary: 'One chat.', auth: true, csrf: false, responses: { 200: json('ChatView') }, errors: ['not_found'] },
  {
    id: 'chatMessages', method: 'GET', path: '/api/chats/{id}/messages', summary: 'One page of a thread, oldest first, ending before `before`.',
    auth: true, csrf: false, query: { before: { schema: { type: 'string' }, note: 'A message created_at.' } },
    responses: { 200: json('ThreadPage') }, errors: ['not_found'],
    notes: ['For a 1:1 chat the server fills from iSnap history when the store holds fewer than 50; a failure there is logged, not answered.'],
  },
  { id: 'chatParticipants', method: 'GET', path: '/api/chats/{id}/participants', summary: 'Group members; a 1:1 chat returns its one contact.', auth: true, csrf: false, responses: { 200: { array: 'Participant' } }, errors: ['not_found'], isnap: true },
  {
    id: 'markRead', method: 'POST', path: '/api/chats/{id}/read', summary: 'The chat was opened, or "Send read receipt" in manual mode.',
    auth: true, csrf: true, request: { json: 'ReadRequest', optional: true, note: 'A body that is missing, not JSON or not a JSON object counts as {}; one over 4,000,000 bytes is an error (P-9).' },
    responses: { 200: json('ReadResult') }, errors: ['not_found', 'invalid_json', 'validation_failed'], isnap: true,
    notes: ['An iSnap 422 comes back as refused (status 200), not as an error.'],
  },
  { id: 'markUnread', method: 'DELETE', path: '/api/chats/{id}/read', summary: '"Mark unread": local only.', auth: true, csrf: true, responses: { 200: json('ChatView') }, errors: ['not_found'] },
  { id: 'typingStart', method: 'POST', path: '/api/chats/{id}/typing', summary: 'Outgoing typing indicator: at most one start per chat per 10 s.', auth: true, csrf: true, responses: { 200: json('TypingResult') }, errors: ['not_found'], isnap: true },
  { id: 'typingStop', method: 'DELETE', path: '/api/chats/{id}/typing', summary: 'Stop the outgoing typing indicator.', auth: true, csrf: true, responses: { 200: json('TypingResult') }, errors: ['not_found'], isnap: true },
  {
    id: 'shareContactCard', method: 'POST', path: '/api/chats/{id}/contact-card', summary: 'Share a contact card.',
    auth: true, csrf: true, request: { json: 'ContactCardRequest' }, responses: { 202: json('ContactCardResult') },
    errors: ['invalid_json', 'not_found', 'unsupported_handle', 'validation_failed', 'idempotency_conflict'], isnap: true,
    notes: ['unsupported_handle (422): a group, or a contact handle that is not a phone number.', 'validation_failed issue: first_name/needs_one_of_phone_email_organization.'],
  },
  // ── messages ──────────────────────────────────────────────────────────────
  {
    id: 'send', method: 'POST', path: '/api/messages', summary: 'Send. The body carries the client idempotency key.',
    auth: true, csrf: true, request: { json: 'SendRequest' }, responses: { 202: json('SendResponse') },
    errors: ['invalid_json', 'validation_failed', 'not_found', 'group_read_only', 'bad_request', 'idempotency_conflict'], isnap: true,
    notes: [
      'validation_failed issues: key/invalid, line_id/required, body/too_big, body/required, attachments/one_file_per_message.',
      'bad_request: the recipient is missing, an email, or not a phone number.',
      'idempotency_conflict (409): the same key with another payload.',
    ],
  },
  { id: 'getMessage', method: 'GET', path: '/api/messages/{id}', summary: 'Re-read one message from iSnap; falls back to the stored copy.', auth: true, csrf: false, responses: { 200: json('MessageView') }, errors: ['not_found'], isnap: true },
  { id: 'cancelMessage', method: 'DELETE', path: '/api/messages/{id}', summary: 'Cancel a queued or held message.', auth: true, csrf: true, responses: { 200: json('MessageView') }, errors: ['too_late_to_cancel', 'not_found'], isnap: true },
  {
    id: 'addReaction', method: 'POST', path: '/api/messages/{id}/reactions', summary: 'A tapback. 202 means requested: reaction.added confirms it.',
    auth: true, csrf: true, request: { json: 'ReactionRequest' }, responses: { 202: json('EmptyObject') },
    errors: ['invalid_json', 'validation_failed'], isnap: true, notes: ['validation_failed issue: type/invalid.'],
  },
  { id: 'removeReaction', method: 'DELETE', path: '/api/messages/{id}/reactions', summary: 'Remove our tapback.', auth: true, csrf: true, responses: { 200: json('ReactionRemoved') }, errors: ['not_found'], isnap: true },
  // ── lookup, files, search ─────────────────────────────────────────────────
  {
    id: 'lookup', method: 'POST', path: '/api/lookup', summary: 'iMessage lookup; a pending answer is repeated after retry_after.',
    auth: true, csrf: true, request: { json: 'LookupRequest' }, responses: { 200: json('LookupView') },
    errors: ['invalid_json', 'validation_failed'], isnap: true, notes: ['validation_failed issue: handle/invalid (missing, empty or over 320 characters).'],
  },
  {
    id: 'upload', method: 'POST', path: '/api/attachments', summary: 'Upload a file; the browser then polls its status.',
    auth: true, csrf: true, request: { multipart: { file: 'the file (its name and type are used)' } }, responses: { 201: json('UploadResult') },
    errors: ['file_too_large', 'audio_too_large', 'validation_failed', 'upload_failed'], isnap: true,
    notes: [
      'file_too_large (413): Content-Length over INBOX_MAX_UPLOAD_BYTES + 1,000,000, or the file over INBOX_MAX_UPLOAD_BYTES.',
      'audio_too_large (413): an audio/* file over 52,428,800 bytes.',
      'validation_failed issues: file/required, file/empty, filename/length (1 to 255 characters after trimming).',
    ],
  },
  { id: 'attachmentStatus', method: 'GET', path: '/api/attachments/{id}', summary: 'Upload status; never a download URL.', auth: true, csrf: false, responses: { 200: json('AttachmentStatusView') }, errors: ['not_found'], isnap: true },
  {
    id: 'downloadFile', method: 'GET', path: '/api/files/{id}', summary: 'File bytes, streamed through the server.',
    auth: true, csrf: false,
    responses: {
      200: {
        binary: {
          headers: {
            'Content-Type': 'the file type',
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': 'sandbox',
            'Content-Disposition': "inline or attachment; filename*=UTF-8''<RFC 5987>",
            'Content-Length': 'when the size is known',
          },
        },
      },
    },
    errors: ['not_found', 'attachment_expired', 'download_failed', 'file_not_ready'], isnap: true,
    notes: ['The site headers are not sent on this route.', 'With the archive on, an archived copy is served.'],
  },
  {
    id: 'search', method: 'POST', path: '/api/search', summary: 'Local message search: stored bodies only.',
    auth: true, csrf: true, request: { json: 'SearchRequest' }, responses: { 200: { array: 'MessageView' } }, errors: ['invalid_json', 'validation_failed'],
    notes: ['Terms are trimmed; fewer than 2 characters give []; terms are cut at 200 characters; at most 50 results, newest first.'],
  },
  // ── live channel ──────────────────────────────────────────────────────────
  {
    id: 'live', method: 'GET', path: '/api/live', summary: 'The browser live channel: view-model patches as Server-Sent Events.',
    auth: true, csrf: false, query: { since: { schema: { type: 'string', pattern: '^\\d+$' }, note: 'Like Last-Event-ID; the header wins.' } },
    responses: { 200: { event_stream: 'LivePatch' } }, errors: [],
  },
  // ── settings ──────────────────────────────────────────────────────────────
  { id: 'listWebhooks', method: 'GET', path: '/api/settings/webhooks', summary: 'Subscriptions and their failed deliveries.', auth: true, csrf: false, responses: { 200: json('WebhooksResponse') }, errors: [], isnap: true },
  {
    id: 'webhookAction', method: 'POST', path: '/api/settings/webhooks', summary: 'Replay a delivery, turn a subscription on, or catch up now.',
    auth: true, csrf: true, request: { json: 'WebhookActionRequest' }, responses: { 200: json('OkResponse') },
    errors: ['invalid_json', 'validation_failed'], isnap: true, feature: 'webhook_admin',
    notes: ['validation_failed (no issues): an unknown action, or replay without id and delivery_id, or activate without id.'],
  },
  // ── access ────────────────────────────────────────────────────────────────
  {
    id: 'login', method: 'POST', path: '/api/login', summary: 'Sign in with APP_PASSWORD; sets the inbox_session cookie.',
    auth: false, csrf: true, request: { json: 'LoginRequest' }, responses: { 200: json('OkResponse') }, errors: ['invalid_json', 'validation_failed', 'wrong_password'],
    notes: ['With no APP_PASSWORD it answers {ok: true} without reading the body.'],
  },
  { id: 'logout', method: 'POST', path: '/api/logout', summary: 'Deletes the session cookie.', auth: true, csrf: true, responses: { 200: json('OkResponse') }, errors: [] },
  // ── demo ──────────────────────────────────────────────────────────────────
  { id: 'demoCalls', method: 'GET', path: '/api/demo', summary: "The demo backend's write log.", auth: true, csrf: false, responses: { 200: json('DemoCalls') }, errors: ['not_found'], notes: ['404 outside demo mode.'] },
  {
    id: 'demoAction', method: 'POST', path: '/api/demo', summary: 'Demo controls: reset, or an inbound message.',
    auth: true, csrf: true, request: { json: 'DemoRequest' }, responses: { 200: json('DemoActionResult') }, errors: ['not_found', 'invalid_json', 'validation_failed'],
    notes: ['reset answers {ok: true} after the re-seed and the first sync, then the live channel sends resync.', 'inbound answers {messageId}, or null for an unknown chat.', '404 outside demo mode; validation_failed (no issues) for anything else.'],
  },
  // ── iSnap webhooks ────────────────────────────────────────────────────────
  {
    id: 'isnapWebhook', method: 'POST', path: '/api/webhooks/isnap', summary: 'The iSnap webhook receiver. Its signature is its only authentication.',
    auth: false, csrf: false, open: true,
    request: { raw: { headers: ['webhook-id', 'webhook-timestamp', 'webhook-signature'], note: 'Standard Webhooks; verify the raw body bytes.' } },
    responses: { 204: { empty: true }, 400: { empty: true } }, errors: [],
    notes: ['Never 410. 400 when verification fails, when no secret is set, in demo mode, and to a body over 5,000,000 bytes.'],
  },
  // ── anything else ─────────────────────────────────────────────────────────
  {
    id: 'unknownApi', method: '*', path: '/api/{path+}', summary: 'Any /api path no operation above handles, with any method.',
    auth: true, csrf: true, responses: { 404: json('ApiErrorBody') }, errors: ['not_found'],
    notes: ['A known path with a method it does not handle answers 405; that body is not part of the contract.'],
  },
];
