# Architecture

How the inbox is built, and where to change what. For every iSnap route, SDK call and event, see [isnap-coverage.md](isnap-coverage.md).

```
Browser (React client components: no iSnap code, no key)
  │  fetch /api/*            JSON, same origin, session cookie (optional in demo mode only)
  │  EventSource /api/live   view-model patches; Last-Event-ID = local change seq
  ▼
Next.js server (Node runtime, ONE long-running process)
  ├─ app/api/* route handlers ─► lib/inbox.ts (service) ─► InboxBackend
  │                                                         ├─ IsnapBackend ─ @isnap/sdk ─► iSnap API
  │                                                         └─ DemoBackend  ─ fictional seed + simulator
  ├─ event sources ─► ingest(event) ─► Store (SQLite) ─► change_log ─► Bus ─► /api/live
  │    ├─ stream   GET /v1/webhooks/events/stream (raw fetch; default when no webhook secret)
  │    ├─ webhook  POST /api/webhooks/isnap (verifyWebhook on the raw body)
  │    ├─ feed     GET /v1/webhooks/events every 5 min (webhook mode)
  │    └─ demo     the simulator, in iSnap's exact event envelope
  └─ jobs (instrumentation.ts): event source, reconcile after each open, lines refresh,
       retention, events_seen trim, pending-webhook drain
```

## Layers

| Folder | What it holds | Runs in |
| - | - | - |
| `app/` | Pages (each renders the client `Shell`) and route handlers | server (handlers), browser (pages) |
| `components/` | React components and CSS Modules | browser |
| `client/` | Fetch wrappers, the live store, sends, drafts | browser |
| `lib/view.ts` | View types shared by server and browser | both |
| `lib/copy/`, `lib/gating.ts`, `lib/phone.ts` | Pure rules: sentences, capability gates, handles | both |
| `proxy.ts`, `lib/access.ts`, `lib/auth.ts` | The access checks before every request, and the session | server |
| `lib/inbox.ts`, `lib/live.ts`, `lib/http.ts`, `lib/body.ts`, `lib/webhook.ts` | The service the routes call, the browser channel, HTTP helpers, the size limits of bodies, the webhook receiver | server |
| `lib/backend/` | `InboxBackend` and its two implementations | server |
| `lib/events/` | Event parsing guards, ingest, reducer, status merge, bus | server |
| `lib/store/` | Every query (the schema is `kit/schema.sql`) | server |
| `lib/sync/` | Reconcile, background jobs, file archiving | server |
| `styles/theme.css` | Every colour, size and font, as CSS variables | browser |

`@isnap/sdk` is imported only in `lib/backend/isnap/**` and `scripts/**` (ESLint `no-restricted-imports`), and those modules import `server-only`. `npm run leak-check` fails if a browser bundle contains SDK code, the API host or a key prefix, or if a comment cites a document that is not in the repository.

## One backend interface

`lib/backend/types.ts` declares `InboxBackend`. Route handlers and jobs use it and nothing else. `IsnapBackend` maps each method to one SDK call or route (named in a comment); `DemoBackend` is a fictional iSnap that enforces the same rules and returns the same refusal codes. A contract suite (`tests/contract/`) runs against both; the live one gets a fake `fetch`.

The live backend uses two SDK clients (`lib/backend/isnap/client.ts`):

- interactive: `maxRetryDelayMs` 5 000 (a 429 with a 60 s wait throws at once with `retryAfter`), `timeoutMs` 10 000, and an overall 20 s deadline per call through `signal`;
- background: the SDK defaults, for reconcile, the feed and refreshes.

A `fetch` wrapper reads the rate-limit headers (never logs them) and spends a rolling budget: 100 requests a minute, 60 of them for `GET`/`POST /v1/messages`, with 20 kept for sends.

## Events: one path for every source

`lib/events/ingest.ts` is the only way state changes from an event:

1. Parse with the SDK's `parseWebhookEvent` (the webhook route verifies first with `verifyWebhook`).
2. Skip families the inbox does not use, storing nothing (`trial.linked` carries a secret).
3. Scope filter: the line id comes from `data.line_id`, `data.message.line_id` or `data.line.id`, and must be in the known-line set (every line `listMine()` has ever returned). An unknown line triggers one debounced refresh.
4. `owned_since` drops a previous owner's events.
5. Network facts the reducer needs are fetched first: a new chat (`chats.get`, is it a group?), and the device-copy check for messages typed on the line's device.
6. One SQLite transaction: insert `event_id` into `events_seen` (a conflict means a duplicate: stop), reduce, append to `change_log`.
7. Publish on the in-process bus; `/api/live` turns changes into view-model patches.

The status merge (`lib/events/status.ts`) makes order irrelevant: cancelled is final, a set `failed_at` wins, the furthest of sent/delivered/read is kept, timestamps are never cleared, and `message.fallback_triggered` never sets a status.

Reconcile (`lib/sync/reconcile.ts`) runs after every stream (re)open, and in webhook mode once at start, because the stream sends nothing from before it opened and the events feed is empty without a subscription: it rereads chats and messages since the last sync, re-reads open outbound messages, then lines and attention. When a run fails, the 5-minute job runs another once its refresh succeeds, until one does.

## Sends

The browser creates the idempotency key when the person presses Send and keeps it with the bubble (`client/sends.ts`). Try again re-posts the same key; Edit and Send again make a new one. Sends in one chat wait for the previous POST. The server (`lib/inbox.ts` `send`) refuses a reused key with another payload, serializes per contact, puts `metadata.inbox_send_id` on the message so events that arrive before the 202 are matched, keeps the 202's `queue_info`, and after a retry refused with `line_not_active`, `line_suspended` or `trial_needs_inbound` looks for the first attempt before saying it failed.

## Browser state

`client/live.ts` is one external store read with `useSyncExternalStore`. Lists and threads are pages from the local store; live patches keep them current. Responses are numbered per kind so an older answer never overwrites a newer one. Failed sends are kept in `sessionStorage`, drafts in `localStorage`; sign-out clears both.

## Layout

`components/Shell.tsx` lays out four columns with container queries (`components/Shell.module.css`): lines (220 px, a 56 px rail when narrow), conversations (280/340 px), the thread (never under 420 px) and the contact panel (340 px from 1 100 px, a drawer below). Under 800 px one pane shows at a time.

## Limits of this design

One process: SQLite and the in-process bus assume a single instance, and serverless hosts cannot hold the event stream open. Running several instances needs a shared store and bus (for example Postgres and its notifications): a fork task.

## Extending

- A new event: add its branch to `lib/events/reducer.ts` and a test in `tests/unit/ingest.test.ts`, then list it in `docs/isnap-coverage.md`.
- A new action: add its gate to `lib/gating.ts` (with the reason to show), its copy to `lib/copy/`, a method to `InboxBackend` and both implementations, then the route and the component.
- Another data source: implement `InboxBackend`.
