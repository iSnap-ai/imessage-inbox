# Version notes

The sources this app is written against do not all describe the same iSnap. This page records the differences, the choices made where they disagree, and what is still open.

## Version skew

| Source | Version |
| - | - |
| docs.isnap.ai | API 2.45.0, SDK 2.2.1 |
| `@isnap/sdk` on npm (pinned here) | 2.4.0, `MIN_API_VERSION` 2.47.0 |
| Production `GET /v1/version` (an unauthenticated call made while this app was specified) | 2.142.19 |
| Newest OpenAPI types | newer still |

The code is written against the 2.4.0 `.d.ts`. Fields that are only in newer types are read through `lib/backend/isnap/compat.ts` and never crash when absent. Unknown fields, enum values and event types are ignored; an unknown `schedule_reason` or protection state is treated as a hold.

What the 2.4.0 types settled while building:

- `MessageV1.system`, `Line.cancel_at`, `Line.pending_variant`, `LineHealth.warnings`, `Chat.is_group`, `Chat.member_count` and `Chat.health` are typed in 2.4.0 (tag N).
- `MessageAttachmentV1` has no `expires_at` in 2.4.0; the app reads it when present and otherwise says nothing about expiry on a bubble.
- `WebhookV1` has no `failure_count`, `last_success_at` or `last_failure_at` in 2.4.0; the webhooks page shows them only when the API returns them.
- `LineHealth` is typed for BYOD lines only (`byod: true`).

## Where the sources disagree, and the default taken

| Question | Default in this app |
| - | - |
| Staging host and a sandbox script | No staging host is named anywhere, and no sandbox script ships. `ISNAP_BASE_URL` defaults to the SDK's production URL; set it yourself for another environment. |
| The event stream and `isnap listen` are not on docs.isnap.ai | Stream mode is the development default (it needs no public URL). Webhook mode is used as soon as `ISNAP_WEBHOOK_SECRET` is set. |
| Newer fields in production (`reason_detail`, `message.held`/`released`, `Line.protection`, `content_retained`, `sender_in_contacts`, calls, contact sync) | Read defensively when present. Calls (`call.*`) and contact sync (BYOP contacts) are not built. |
| Rate-limit scope: per network address (docs) or per account (OpenAPI, SDK README) | Assume the budget is shared with anything else on the account or address: 100 a minute, 60 for messages, 20 kept for sends. |
| Line health of non-BYOD lines: 403 `rental_health_not_exposed` (docs, SDK 2.4.0) or `{ byod: false, state }` (newest types) | Both are handled; the line panel then points to Attention. |
| Group chats: unmarked with no member list (docs 2.45.0) or `is_group`, `member_count` and participants (types) | Use `is_group` when present; a chat without it renders as 1:1. Groups are read-only, so typing to a group is never attempted. |
| Hold wording | One file, `lib/copy/holds.ts`, for the owner to review. |
| Opted-out contacts: does iSnap refuse the send? | The app only warns: the composer asks before sending to an opted-out contact. |
| Trial keys | Trial mode is not built. A trial key is recognized and shown as such; attachments and cards are gated off for it. |
| App authentication | A shared password with an HMAC-signed session cookie when `APP_PASSWORD` is set; open otherwise (demo and local development). Live mode in production refuses to serve without a password. |
| Privacy defaults | Local message history 30 days (`INBOX_RETENTION_DAYS`); received files are not copied (`INBOX_ARCHIVE_ATTACHMENTS=false`). |
| Direct browser upload to `upload_url` | Not used: files go through the server, and `upload_url` never reaches the browser. |
| "Send later" at a chosen time | Not built: the send body has no send-time field, and holding messages in the app would need a job runner. |
| What Android lines report | The demo assumes typing events come from Android lines only; the app shows only what arrives. |
| Error code of a send that a BYOD Mac without SMS cannot deliver | Not documented; the demo uses `null`, and the bubble adds "This line cannot send SMS." when the line's snapshot shows it. |

## Fixes suggested upstream

Seen while building against the published package and the docs:

- The docs' SDK pages describe 2.2.1; npm ships 2.4.0.
- `examples/handle-webhook.ts` in the package answers with JSON bodies, including `err.message` on a refused signature; the docs ask for empty bodies and never to show `message`.
- The package's CHANGELOG lists pools under "Unreleased" although they ship in 2.4.0, and one entry carries an internal tracker reference.
- `ErrorIssue.path` is typed `string` while it is an array at run time (the JSDoc says so).
- When a caller's own `AbortSignal` ends a call, the SDK's connection error message says "Request aborted after {timeoutMs}ms", which names the per-attempt timeout instead.
- The event stream is under `/v1/webhooks`, but the docs' line-scoped key tables do not say whether it follows the key's lines (the OpenAPI types say it does).
- The Chat SDK adapter answers 401 to a bad signature while the webhook docs ask receivers for 400; both are fine (neither is 410), but the guidance differs.
- `CursorPage` and the generated types are not exported, so resumable paging and `GET /v1/attention` need local types.
- The CLI README shows a `line.active` event type that does not exist, its gap advice points to an events feed that is empty without a subscription, and its stream reconnect ignores `retry_after` on 429 (as reported by the build specification; not re-checked here).
