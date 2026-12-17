# Line-scoped keys

Give each deployment of iSnap Inbox an API key of its own, so you can revoke it alone. A key created with a list of lines is recommended: it limits messages, chats and lines to the lines you list.

A line-scoped key is not a security boundary. The iSnap docs ([Authentication](https://docs.isnap.ai/authentication)) list the operations where the list does not apply:

| Operations | What a line-scoped key can do |
| - | - |
| `PATCH /v1/lines/{id}` | Change the metadata and the billing anchor of any line of the account. |
| `GET /v1/lines/{id}` | Read the full phone number of any line of the account. |
| The nine operations under `/v1/webhooks`, the events feed included | Subscribe to the events of every line, and read the events and the delivery records of every line, message content included. |
| The six operations under `/v1/pre-orders` | Create, read, update, confirm and cancel pre-orders. |
| `POST /v1/attachments`, `GET /v1/attachments/{id}` | Create attachments, and read every attachment the account can read. |
| `POST /v1/lookup` | Run a lookup from any line of the account. |
| `POST` and `DELETE /v1/chats/{chat_id}/typing`, `POST /v1/chats/{chat_id}/read` | Act on any chat of the account. |
| `POST /v1/trial/init`, `GET` and `PATCH /v1/trial/{trial_id}`, `POST /v1/trial/{trial_id}/revoke` | Start, read, update and revoke trials. |
| `POST /v1/byod/pair` | Issue activation codes. |
| The five operations under `/v1/macos-sessions` | Rent, read, update, cancel and uncancel hosted macOS sessions. |

In stream mode the inbox reads `GET /v1/webhooks/events/stream`, which is also under `/v1/webhooks`. So it receives the events of every line of the account, message content included, even with a line-scoped key, and drops those outside its lines when they arrive. `npm run webhook:create` subscribes with `ISNAP_LINE_IDS` as `line_ids` when that is set.

The docs say it plainly: do not use a line-scoped key to separate one system or one team from the rest of your account.

`ISNAP_LINE_IDS` is not a security boundary either. It is a display filter: it chooses which lines the inbox shows.

Every message sent with any key reaches a real person, `isnap_test_` keys included: iSnap has no simulated send. To try the app, use demo mode, which needs no key.

Checked against docs.isnap.ai on 17 December 2026. Back to [Connect your iSnap line](../README.md#connect-your-isnap-line).
