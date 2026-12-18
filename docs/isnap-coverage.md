# iSnap coverage

Every iSnap route, SDK call and event this app uses, the file that uses it, and where its definition comes from. `npm run coverage-check` fails when a route string in `lib/backend/isnap/**` is missing here.

**Tags**

- **D**: on docs.isnap.ai (which describes API 2.45.0 and SDK 2.2.1).
- **N**: in the types of the published `@isnap/sdk` 2.4.0, not in the docs.
- **M**: only in newer OpenAPI types; not in the 2.4.0 types. Read defensively through `lib/backend/isnap/compat.ts`.
- **?**: availability not confirmed. Read defensively.

All SDK calls live in `lib/backend/isnap/backend.ts` unless stated. The same operations are mirrored, with fictional data, by `lib/backend/demo/backend.ts`.

## Routes and SDK calls

| Route | SDK call | Tag | Used for | Docs page |
| - | - | - | - | - |
| `GET /v1/lines/my` | `lines.listMine()` | D | Key check (never a send), the line list, the known-line set (`lib/runtime.ts` LineSync) | api-reference/lines/list-my-lines, authentication |
| `GET /v1/lines/{id}` | `lines.get(id)` | D | Re-reading a rented or BYOD line (404 for shared, test and pool lines) | api-reference/lines |
| `PATCH /v1/lines/{id}` | `lines.patch(id, { metadata })` | D | Line label (O18), behind a warning. Sends only `inbox_label` (`null` removes it): iSnap merges | guides/managing-lines#metadata |
| `GET /v1/lines/{id}/health` | `lines.health(id)` | D | Line panel; capability gating. With each line refresh: BYOD lines, and any other line whose last event is offline, degraded or disconnected. Two shapes: 403 `rental_health_not_exposed` or `{ byod: false, state }` | api-reference/lines/get-line-health |
| `GET /v1/lines/{id}/quota` | `lines.quota(id)` | D | Quota meter next to the composer; `*_frees_at` | guides/sending-limits |
| `GET /v1/lines/{id}/config` | `lines.getConfig(id)` | D | Read-only config in the line panel | api-reference/lines |
| `GET /v1/lines/{id}/queue` | `lines.queue(id, { status })` | D | Queue in the line panel, with Cancel on message items | api-reference/lines/get-line-queue |
| `GET /v1/lines/{id}/health-score` | `lines.healthScore(id, { since })` | N | Risk-score sparkline | — |
| `GET /v1/lines/{id}/health-score/report` | `lines.healthReport(id)` | N | Risk report (up to 3 items) | — |
| `GET /v1/attention` | `request('GET', '/v1/attention')` (no SDK method) | D | Status dot, attention banner, `detail_withheld` copy | api-reference/attention |
| `GET /v1/chats` | `request('GET', '/v1/chats', …, { query })` (manual paging) | D | Chat walk, reconcile, health filter, finding a new chat after a send | api-reference/chats/list-chats |
| `GET /v1/chats/{chat_id}` | `chats.get(id)` | D | A chat first seen in `message.received` (is it a group?) | api-reference/chats |
| `GET /v1/chats/{chat_id}/participants` | `request('GET', …)` (no SDK method) | N | Group members | — |
| `POST /v1/chats/{chat_id}/read` | `chats.markRead(id, {})` | D | Read receipts, once per open | guides/conversations#read-receipts |
| `POST` / `DELETE /v1/chats/{chat_id}/typing` | `chats.typingStart(id, {})`, `chats.typingStop(id)` | D | Outgoing typing indicator | guides/conversations#typing-indicators |
| `POST /v1/chats/{chat_id}/share-contact-card` | `chats.shareContactCard(id, card, { idempotencyKey, maxRetries: 0 })` | D | Contact card (O6) | api-reference/chats/share-contact-card |
| `GET /v1/messages` | `request('GET', '/v1/messages', …, { query })` (manual paging); `contact` filter is N | D | Thread history, reconcile, "Leaving next" (`sort=scheduled_for`) | api-reference/messages/list-messages, pagination |
| `POST /v1/messages` | `messages.send(body, { idempotencyKey })` | D | Every send; the key is held with the draft | guides/sending-messages, idempotency |
| `GET /v1/messages/{id}` | `messages.get(id)` | D | Re-reading non-final messages; the device-copy check (I12); 404 → null | api-reference/messages |
| `DELETE /v1/messages/{id}` | `messages.cancel(id)` | D | Cancel a queued or held message | guides/sending-messages |
| `POST` / `DELETE /v1/messages/{id}/reactions` | `messages.addReaction`, `messages.removeReaction` (a new key per action) | D | Tapbacks | guides/conversations#reactions |
| `POST /v1/lookup` | `lookup.check({ handle, from_line_id })` | D | iMessage lookup before a new conversation | guides/lookup |
| `POST /v1/attachments` | `attachments.create(meta, { idempotencyKey })`, then one `PUT` to `upload_url` with no key | D | Upload, by hand so the id is kept | guides/attachments |
| `GET /v1/attachments/{id}` | `attachments.get(id)` | D | Upload status (polled every 3 s); a fresh `download_url` per download | guides/attachments |
| `GET /v1/health` | `client.health()` | D | API status in the footer (O15) | — |
| `GET /v1/version` | `client.version()` | D | API version in the footer (O15) | — |
| `GET /v1/fleet/health` | `fleet.health()` | N | Fleet benchmark (O16), fleet figures only | — |
| `GET /v1/webhooks/events/stream` | raw `fetch` (`lib/backend/isnap/stream.ts`): the SDK buffers whole bodies | N | Live events in stream mode (the development default) | — (OpenAPI types and the CLI README only) |
| `GET /v1/webhooks/events` | `webhooks.events({ since })` (`lib/backend/isnap/feed.ts`) | D | Feed catch-up in webhook mode | webhooks/pulling-events |
| `GET /v1/webhooks` | `webhooks.list()` | D | Settings: subscriptions | webhooks/overview |
| `PATCH /v1/webhooks/{id}` | `webhooks.update(id, { active: true })` | D | Turn on an Inactive subscription | webhooks/overview |
| `GET /v1/webhooks/{id}/deliveries` | `webhooks.deliveries(id, { status })` | D | Failed deliveries (never `request_body_snippet`) | webhooks/delivery |
| `POST /v1/webhooks/{id}/deliveries/{delivery_id}/replay` | `webhooks.replay(id, deliveryId, { maxRetries: 0 })` | D | Replay a delivery | webhooks/delivery |

Helpers with no network: `verifyWebhook` and `parseWebhookEvent` (`lib/webhook.ts`, `lib/events/ingest.ts` through `lib/backend/isnap/events.ts`), and the family guards `isMessageEvent`, `isReactionEvent`, `isTypingIndicatorEvent`, `isLineEvent`, `isBindingEvent`, `isPreOrderEvent`, `isPoolEvent` (N).

Not called, on purpose: operations that cost money or cannot be undone (`lines.assign`, `reserve`, `activate`, `release`, `terminate`, `cancel`, `uncancel`, `setVariant`, `transferOwnership`, `convertToTest`, `convertFromTest`, `setAnniversary`, `mintShared`, `createInvite`, `byod.pair`, `preOrders.*`, `macosSessions.*`, `trial.init`), `lines.updateConfig`, API keys and billing, and `GET /v1/trial/status`.

## Events

All events enter through `lib/events/ingest.ts` and are applied by `lib/events/reducer.ts`.

| Event | Tag | Effect |
| - | - | - |
| `message.received` | D | Store the message; `chat_id` places it; `contact_name` is the only source of names; local unread +1 |
| `message.queued`, `.scheduled`, `.sent`, `.delivered`, `.read`, `.failed`, `.cancelled` | D | Status merge (`lib/events/status.ts`) |
| `message.sent` with `origin: device` | D | A message typed on the line's device, after the duplicate-copy check |
| `message.read`, inbound, with `chat_id` | D | Our own mark-read from any client: local unread to 0 |
| `message.fallback_triggered` | D | Records the service tried; never sets the status |
| `message.held`, `message.released` | M | Hold details on the bubble |
| `reaction.added`, `.received`, `.removed` | D | Reactions per author |
| `typing_indicator.started`, `.stopped` | D | Typing dots (not stored) |
| `line.connected`, `.disconnected`, `.offline`, `.degraded`, `.apple_id_flagged` | D | Status dot; attention refresh |
| `line.quota_warning`, `.quota_exceeded` | D | Quota meter refresh |
| `line.capability_changed` | D | Replaces `runtime_capabilities` (gating) |
| `line.terminated` | D | Line marked ended |
| `line.variant_changed`, `.variant_scheduled`, `.variant_unscheduled` | D | `inbound_only` and `pending_variant` |
| `line.phone_number_changed` | N | Applied when `changed_at` is later |
| `line.protection_changed` | M | Applied when `changed_at` is later; the next line list replaces it |
| `binding.released` | D | Shared-line note: the contact's number was released |
| `pre_order.fulfilled` | D | Refresh `listMine()` |
| `pool.member_added` | N | Refresh `listMine()` |
| `webhook.test` | D | Answered 204, nothing applied |
| `trial.*`, `macos_session.*`, `scaling.*`, `call.*`, unknown | — | Acknowledged and ignored; nothing stored (`trial.linked` carries a secret) |

## Fields read defensively

| Field | Tag | Notes |
| - | - | - |
| `Chat.is_group`, `member_count`, `health` | N | Groups are read-only; `health` drives badges, the reply-lane chip and the inbound-only gate |
| `MessageV1.system` | N | Typed in 2.4.0. System notices render centred |
| `Line.cancel_at`, `Line.pending_variant` | N | Typed in 2.4.0 |
| `LineHealth.warnings` | N | Typed in 2.4.0 |
| `MessageAttachmentV1.expires_at` | ? | Not in the 2.4.0 type; read when present |
| `MessageV1.reason_detail`, `content_retained`, `sender_in_contacts` | M | `lib/backend/isnap/compat.ts` |
| `Line.protection` | M | `lib/backend/isnap/compat.ts` |
| Subscription `failure_count`, `last_success_at`, `last_failure_at` | ? | Not in the 2.4.0 `WebhookV1` type |
