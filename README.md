# imessage-inbox

An open-source iMessage inbox, with RCS and SMS, to fork and restyle. It is built on the [iSnap SDK](https://www.npmjs.com/package/@isnap/sdk) (`@isnap/sdk` 2.4.0). It is for developers, and the AI agents they work with, who want a correct starting point for an inbox on iSnap lines: three panes (lines, conversations, thread), live updates, and every iSnap inbox feature used the way the [iSnap docs](https://docs.isnap.ai) prescribe. With no API key it runs in demo mode: made-up data, no network call to iSnap, and no message sent to anyone. The design is plain on purpose: one CSS file of variables restyles it.

## Status

Work in progress, built step by step on `main`. The boxes below are ticked only when the feature works in the code on `main` today.

**Done so far**

- [x] Project setup: Next.js 16 (App Router, TypeScript strict), the SDK pinned to 2.4.0, lint with an import fence that keeps the SDK on the server, a test setup that blocks network access, CI, a Dockerfile, and a check that no SDK code, iSnap host or key prefix reaches the browser bundles.

**Core**

- [ ] C1 Start-up in demo or live mode, key check with `GET /v1/lines/my` (never a send)
- [ ] C2 Line switcher with status, lifecycle notes and the known-line set
- [ ] C3 Conversation list: local unread, health chips, local search
- [ ] C4 Thread view: runs, day lines, quoted replies, message details
- [ ] C5 Compose and send: optimistic bubble, idempotency key held with the draft, sends serialized per chat
- [ ] C6 Status, receipts and service: the status merge rules, "Went as" / "Tried as" fallback notes
- [ ] C7 Held messages with a plain reason for every `schedule_reason`, and Cancel
- [ ] C8 Failed messages by `error_code`, and Send again with a new key
- [ ] C9 Read receipts and local unread (`chats.markRead` once per open)
- [ ] C10 New conversation
- [ ] C11 Attachments: upload, send when ready, display, download through the server
- [ ] C12 Live updates and a connection indicator

**Important**

- [ ] I1 Lookup before a new conversation
- [ ] I2 Sending limits next to the composer, reply-lane chip
- [ ] I3 Cancel a queued or held message
- [ ] I4 Reactions (tapbacks)
- [ ] I5 Typing indicators, both ways
- [ ] I6 Threaded reply
- [ ] I7 Group chats (read-only) and participants
- [ ] I8 Contact names from `message.received`
- [ ] I9 Chat health badges and filter
- [ ] I10 Line panel: health, attention, risk score, queue, config
- [ ] I11 Line kinds at send time and shared lines
- [ ] I12 Messages typed on the line's device, with the duplicate-copy check
- [ ] I13 Ignore a previous owner's chats and events (`owned_since`)
- [ ] I14 Webhook setup scripts, deliveries, replay and secret rotation
- [ ] I15 Voice note playback
- [ ] I16 Archive received files (off by default)

**Optional**

- [ ] O1 Effects
- [ ] O2 Typing before send
- [ ] O3 Send during quiet hours (with a confirmation)
- [ ] O4 Advanced send options (priority, cancel on reply, contact origin)
- [ ] O5 Metadata shown in Details
- [ ] O6 Share a contact card
- [ ] O7 Record a voice note
- [ ] O9 Hold details
- [ ] O10 Content retention marker
- [ ] O15 API status in the footer
- [ ] O16 Fleet benchmark
- [ ] O17 Bot example with `@isnap/sdk/chat-sdk`
- [ ] O18 Line label
- [ ] O19 Local message search

**Docs and checks**

- [ ] `docs/isnap-coverage.md`: every iSnap route, SDK call and event, the file that uses it, and its source version
- [ ] `docs/architecture.md`, `docs/version-notes.md`, `CONTRIBUTING.md`, `llms.txt`
- [ ] Unit, contract and end-to-end tests (demo mode only)
- [ ] Screenshots from demo mode, light and dark, desktop and phone

## Quick start (demo mode)

You need Node.js 24 (the version in `.nvmrc`; 20.9 or later works).

```sh
git clone https://github.com/iSnap-ai/imessage-inbox.git
cd imessage-inbox
npm install
npm run dev
```

Then open http://localhost:3000. No env file is needed: demo mode is the default.

Today the dev server starts and shows a placeholder page. The inbox lands in the next commits (see the checklist).

## Use your iSnap account

Every message sent in live mode reaches a real person, **even with an `isnap_test_` key**: iSnap has no simulated send. Use demo mode to try the app.

1. Create an API key in the [iSnap dashboard](https://platform.isnap.ai). Give this deployment a key of its own, so you can revoke it alone.
2. Copy `.env.example` to `.env.local` and set:
   - `INBOX_MODE=live`
   - `ISNAP_API_KEY=` your key
   - optionally `ISNAP_LINE_IDS=` a comma list of the lines to show (a display filter, not a security boundary)
3. Run `npm run dev`. The key is read only on the server. It is never sent to the browser, and no variable is prefixed with `NEXT_PUBLIC_`.

**Line-scoped keys.** A key created with a list of lines is recommended for this app: it limits messages, chats and lines to the lines you list. It is not a security boundary. The iSnap docs ([Authentication](https://docs.isnap.ai/authentication.md)) list where the list does not apply:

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

The docs say it plainly: do not use a line-scoped key to separate one system or one team from the rest of your account.

## How it works

This is the design being built. The checklist above says which parts work today.

- **Three panes.** Lines on the left, conversations in the middle, the open thread on the right, and a contact panel beside it on wide screens. Under 800 px one pane shows at a time.
- **One backend interface.** Route handlers call one interface, `InboxBackend`. It has two implementations: `IsnapBackend`, which calls iSnap through `@isnap/sdk`, and `DemoBackend`, a fictional iSnap that runs in the process with no network. The demo emits events in iSnap's exact event envelope, so the same event code runs in both modes.
- **Staying live.** In development the server reads iSnap's event stream (`GET /v1/webhooks/events/stream`). In production iSnap sends signed webhooks to `/api/webhooks/isnap`, which verifies the raw body and answers 204 at once. After a gap (a restart, a reconnect), the server catches up by re-reading chats and messages, and in webhook mode the events feed. Every event is applied once, by `event_id`. The browser gets changes from the server over its own event stream.
- **A local store.** SQLite keeps the history this inbox has seen, because iSnap deletes messages 72 hours or more after recording them.
- **Held messages.** iSnap can hold a message (quiet hours, sending limits, spacing). The thread shows a dashed bubble with a plain sentence for the reason, the time it is expected to leave, and Cancel.

## iSnap features it uses

The full list, with the file that uses each route and event, will be in `docs/isnap-coverage.md`. In short:

| Area | SDK calls and routes |
| - | - |
| Lines | `lines.listMine`, `lines.get`, `lines.health`, `lines.quota`, `lines.queue`, `lines.getConfig`, `lines.healthReport`, `lines.healthScore`, `GET /v1/attention` |
| Chats | `GET /v1/chats`, `chats.get`, `chats.markRead`, `chats.typingStart` / `typingStop`, `chats.shareContactCard`, `GET /v1/chats/{chat_id}/participants` |
| Messages | `messages.send`, `GET /v1/messages`, `messages.get`, `messages.cancel`, `messages.addReaction` / `removeReaction` |
| Files | `attachments.create`, `attachments.get` |
| Lookup | `lookup.check` |
| Events | `verifyWebhook`, `parseWebhookEvent`, the event stream, `webhooks.events` (feed), `webhooks.list` / `deliveries` / `replay` / `update` |

The app does not call operations that cost money or cannot be undone (buying, releasing or transferring lines, keys, billing).

## Project layout

```
app/              Next.js pages and API route handlers (Node runtime)
lib/              server code: backend interface, iSnap and demo backends, event pipeline, store, copy, gating
styles/theme.css  every colour, size and font, as CSS variables (light and dark)
scripts/          bundle leak check, coverage check
tests/            unit, contract and end-to-end tests; demo data only
.github/          CI
```

## Configuration

All settings are environment variables, listed with their defaults in [`.env.example`](.env.example). The main ones:

| Variable | Default | Meaning |
| - | - | - |
| `INBOX_MODE` | `demo` | `demo` or `live` |
| `ISNAP_API_KEY` | | Needed in live mode. Server only. |
| `ISNAP_EVENTS` | `auto` | `stream`, `webhook`, or `auto` (webhook when a secret is set) |
| `ISNAP_WEBHOOK_SECRET` | | Comma-separated signing secrets, newest first |
| `APP_PASSWORD` | | Needed for live mode in production |
| `INBOX_DATA_DIR` | `./data` in live mode | Where the SQLite file lives; in memory in demo mode |
| `INBOX_RETENTION_DAYS` | `30` | Local message history kept |
| `INBOX_READ_RECEIPTS` | `open` | `open` sends read receipts when a chat is opened; `manual` adds a button instead |

## Deploy

Run it as one long-running Node process, for example with the included `Dockerfile`, with a volume for `INBOX_DATA_DIR`. Serverless hosts do not fit: they cannot hold iSnap's event stream open, and SQLite and the in-process event bus assume a single instance. A shared store such as Postgres is a fork task.

## Security and personal data

- The API key and the SDK stay on the server. Lint refuses an SDK import outside the server folders, and `npm run leak-check` fails if a browser bundle contains SDK code, the iSnap API host or a key prefix.
- No analytics, and no third-party scripts, fonts or images.
- Tests never reach the network: a guard blocks every request to a host other than localhost.
- Message text, phone numbers, contact names, file names and lookup handles are personal data. The app is being built to log ids only, and to render other people's text as text.
- Demo data is invented: names that are obviously made up, numbers in the +1 202 555-01xx range, and `example.com` addresses.

## For AI agents

Read [AGENTS.md](AGENTS.md) first: it lists the iSnap rules to keep when you change this app, starting with "never send a message to test". `CLAUDE.md` points to it. An `llms.txt` index will follow with the docs.

## Contributing

Run `npm run check` (lint, typecheck, tests, build, leak check) before you open a pull request. Use only invented data: no real names, numbers, photos, keys or screenshots. A new runtime dependency needs a stated reason. Report security issues to the maintainers privately, not in a public issue.

## Links

- iSnap docs: https://docs.isnap.ai
- iSnap SDK on npm: https://www.npmjs.com/package/@isnap/sdk

## License

MIT. See [LICENSE](LICENSE).
