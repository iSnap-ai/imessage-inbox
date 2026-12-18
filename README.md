<div align="center">

<a href="#quick-start"><img src="docs/assets/readme/hero.png" width="100%" alt="iSnap Inbox banner: The open-source iMessage inbox, built on the iSnap API, with iMessage, RCS and SMS from real iPhones, beside a sample conversation marked Delivered"></a>

# iSnap Inbox: open-source iMessage, SMS and RCS inbox for Next.js

**Read and answer iMessage, SMS and RCS from a web inbox you host.**<br>A Next.js and TypeScript app on the iSnap API. It opens in demo mode with made-up data, so you can try it before you add a key.

[![CI](https://github.com/iSnap-ai/imessage-inbox/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/iSnap-ai/imessage-inbox/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-0b7285)](LICENSE) [![@isnap/sdk 2.4.0](https://img.shields.io/badge/%40isnap%2Fsdk-2.4.0-1a73e8)](https://www.npmjs.com/package/@isnap/sdk) [![Demo mode: no API key needed](https://img.shields.io/badge/demo%20mode-no%20API%20key%20needed-2ea44f)](#quick-start)

[Try the demo](#quick-start) &nbsp;·&nbsp; [How it works](#how-it-works) &nbsp;·&nbsp; [Add it to your CRM](#add-imessage-and-sms-to-your-own-crm) &nbsp;·&nbsp; [iSnap docs](https://docs.isnap.ai) &nbsp;·&nbsp; [Get an iSnap API key](https://platform.isnap.ai/?utm_source=github&utm_medium=readme&utm_campaign=imessage-inbox)

</div>

## What it does

iSnap Inbox is an open-source (MIT) web inbox for iMessage, SMS and RCS, built with Next.js and TypeScript on the iSnap iMessage API ([`@isnap/sdk`](https://www.npmjs.com/package/@isnap/sdk) 2.4.0). You don't have to keep a Mac running: every message goes out from a line, a phone number on a real device that iSnap runs or on your own paired device. iSnap's dashboard manages your lines; this is the inbox for them. Fork it to add two-way texting to your CRM or support desk, or to give your AI agent a human inbox.

<p align="center">
  <img src="docs/assets/readme/conversation-dark.png" width="720" alt="Illustrated iMessage conversation: a blue bubble marked Delivered then Read, a heart tapback, and a dashed message waiting because the line spaces out its messages, with the time it leaves">
  <br><sub>An illustration with a made-up contact.</sub>
</p>

| What the inbox does | iMessage | RCS | SMS |
| - | - | - | - |
| Send and receive messages | `yes` | `yes` | `yes` |
| Tapbacks (reactions) | `yes` | `no` | `no` |
| Screen and bubble effects | `yes` | `no` | `no` |
| Group chats | `read only` | `read only` | `read only` |

Typing indicators and read receipts that you send work on iMessage lines only. iSnap does not send to group chats. **Where data goes:** in live mode, messages pass through iSnap and the inbox keeps its own copy in SQLite on your server. In demo mode nothing leaves your machine.

## Quick start

You need Node.js 24 (the version in `.nvmrc`; 22.12 or later also works).

```sh
git clone https://github.com/iSnap-ai/imessage-inbox.git
cd imessage-inbox
npm install
npm run dev
```

Open http://localhost:3000. With no env file it opens in demo mode: made-up lines and contacts, no call to iSnap, nothing sent. **Simulate a reply** makes a contact answer. About one send in ten fails on purpose, to show failures (`DEMO_FAIL_RATE=0 npm run dev` turns that off).

<p align="center">
  <img src="docs/assets/readme/inbox-demo-dark.png" width="600" alt="iSnap Inbox in demo mode on a desktop: lines, the conversation list, an iMessage thread with two held messages, and the contact panel">
  <img src="docs/assets/readme/inbox-demo-phone.png" width="173" alt="iSnap Inbox in demo mode on a phone: one iMessage thread with held messages and the composer">
  <br><sub>Demo mode, made-up contacts. Nothing is sent until you add a key.</sub>
</p>

### Connect your iSnap line

> [!WARNING]
> In live mode every send reaches a real person, **even with an `isnap_test_` key**: iSnap has no simulated send.

1. Create an API key in the [iSnap dashboard](https://platform.isnap.ai), for this deployment only. Your account needs an active line ([Getting a line](https://docs.isnap.ai/guides/getting-a-line)).
2. Run `cp .env.example .env.local`, then set `INBOX_MODE=live`, `ISNAP_API_KEY` and `APP_PASSWORD`. Live mode does not start without a password of at least 16 characters, also on your own machine: `openssl rand -base64 24` makes one. The network your computer is in can reach the server. Every setting and its default is in [`.env.example`](.env.example).
3. Run `npm run dev`. The key stays on the server: no variable starts with `NEXT_PUBLIC_`. A line-scoped key is recommended, but it is not a security boundary: see [docs/keys.md](docs/keys.md).

With no signing secret, the server reads iSnap's event stream, which needs no public URL. For webhooks (recommended in production), run `npm run webhook:create -- --url https://<your host>/api/webhooks/isnap` yourself. It subscribes to `message.*`, `reaction.*`, `typing_indicator.*`, `line.*`, `binding.released`, `pre_order.fulfilled` and `pool.member_added`, and writes `ISNAP_WEBHOOK_SECRET` into `.env.local` without showing it. iSnap refuses localhost URLs. `npm run webhook:rotate -- --id <subscription id>` replaces the secret ([Webhooks overview](https://docs.isnap.ai/webhooks/overview)).

### Deploy

Run one long-running Node process, for example with the included `Dockerfile`, with a volume for `INBOX_DATA_DIR`. Set `APP_PASSWORD` (live mode needs one of at least 16 characters: `openssl rand -base64 24`), and create the webhook subscription with `npm run webhook:create`. Put the inbox behind HTTPS: in production the session cookie is `Secure`, so over plain http the browser drops it and signing in returns to the form. Serverless hosts such as Vercel do not fit: they cannot hold the event stream open, and SQLite assumes a single instance.

## How it works

<p align="center">
  <img src="docs/assets/readme/how-it-works-dark.png" width="800" alt="How it works: browser, your Next.js server holding the API key and @isnap/sdk, the iSnap API, a real iPhone line sending iMessage, RCS or SMS, and the contact; events and live updates flow back; demo mode uses made-up data and sends nothing">
</p>

1. **Someone texts your line.** The line is a real device that iSnap runs, or your own paired device.
2. **iSnap tells your server,** by signed webhook when `ISNAP_WEBHOOK_SECRET` is set (recommended in production), otherwise by the event stream. Each event is applied once, by `event_id`.
3. **The inbox stores and threads it** in SQLite on your server, and pushes the change to the browser.
4. **You reply.** Your server calls the iSnap API with `@isnap/sdk`, and the line sends iMessage, or SMS or RCS when the person is not on iMessage. A message iSnap holds (quiet hours, sending limits) shows why, when it leaves, and Cancel.

Demo mode replaces iSnap with a fictional one inside the process that emits the same events, so steps 1, 2 and 4 are simulated.

## Status: what works today

Checked on 17 December 2026 in demo mode at 1440 px and 390 px wide. Live mode was not part of the check. This section is updated as features land.

- **Works:** three panes and the line switcher; the conversation list with search by name or number and filters; threads with quoted replies, tapbacks, effects and details; sending with Delivered, Read and "Went as SMS"; held messages with why and when they leave; failed messages with Send again; new conversations with an iMessage lookup; files, voice-note recording and contact cards; typing both ways; read-only group chats; sending limits; live updates; settings and webhook replay; dark mode.
- **Partly:** the phone layout (no line panel, and a thread opens just short of its newest message); read receipts (a message that arrives in the open thread stays unread); the line panel's quiet hours when they cross midnight; voice-note playback (`.caf` plays only in Safari); Cancel on a held message (it can send a typing indicator when the text returns to the composer); the demo wording on New conversation; the contact header on a released shared line; queue row numbers.
- **Added since the check, not yet tested:** webhook setup scripts (`npm run webhook:create` and `webhook:rotate`); `npm run screenshots`; a Chat SDK bot in [`examples/bot`](examples/bot); archiving received files (off by default).
- **Not checked:** loading older messages, the retention marker, live mode.
- **Not yet:** search in message text from the list; trial mode; syncing contact names to iSnap; line pools; call events.

## Make it yours

```text
app/               pages and API route handlers (Node runtime)
components/        the inbox screens
client/            browser side: fetch, live store, sends, drafts
lib/backend/       InboxBackend: the iSnap and the demo implementations
lib/events/        event pipeline: parse, apply once by event_id
lib/copy/          every sentence shown for holds, failures and receipts
styles/theme.css   every colour, size and font, light and dark
scripts/           webhook setup, screenshots, checks
examples/bot/      an optional Chat SDK bot, not installed with the inbox
tests/             unit and contract tests, demo data only (end-to-end: kit/conformance)
```

Restyle in `styles/theme.css`, reword in `lib/copy/`, and add a data source by implementing `InboxBackend` ([`lib/backend/types.ts`](lib/backend/types.ts)). Coding agents: read [AGENTS.md](AGENTS.md) first. [docs/architecture.md](docs/architecture.md) explains the layers, the event pipeline and sends, and [`docs/isnap-coverage.md`](docs/isnap-coverage.md) maps each iSnap route, SDK call and event the app uses to its file.

The same inbox, with the same web UI, API and tests, in other languages:

| Language | Stack | Repository |
| - | - | - |
| TypeScript | Next.js 16, official `@isnap/sdk` | [iSnap-ai/imessage-inbox](https://github.com/iSnap-ai/imessage-inbox) (this repository) |
| Python | FastAPI, httpx2 | [iSnap-ai/imessage-inbox-python](https://github.com/iSnap-ai/imessage-inbox-python) |
| PHP | Laravel | [iSnap-ai/imessage-inbox-laravel](https://github.com/iSnap-ai/imessage-inbox-laravel) |
| Java | Spring Boot 4 | [iSnap-ai/imessage-inbox-spring-boot](https://github.com/iSnap-ai/imessage-inbox-spring-boot) |
| C# | ASP.NET Core, .NET 10 | [iSnap-ai/imessage-inbox-dotnet](https://github.com/iSnap-ai/imessage-inbox-dotnet) |
| Go | net/http, one binary | [iSnap-ai/imessage-inbox-go](https://github.com/iSnap-ai/imessage-inbox-go) |
| Rust | Axum, one binary | [iSnap-ai/imessage-inbox-rust](https://github.com/iSnap-ai/imessage-inbox-rust) |

### Add iMessage and SMS to your own CRM

Fork the inbox and connect it to your records, or copy its two server pieces into your app. **Sending** (this reaches a real person, even with an `isnap_test_` key):

```ts
import { randomUUID } from 'node:crypto'
import { ISnapClient } from '@isnap/sdk'

const client = new ISnapClient({ apiKey: process.env.ISNAP_API_KEY!, maxRetries: 2 })
const idempotencyKey = randomUUID() // one per message: store it with your record, reuse it only to retry

const message = await client.messages.send(
  { line_id: 'line_…', to: '+12025550142', body: 'Hi Avery, your viewing is confirmed for 3 PM.' },
  { idempotencyKey },
)
// "queued" leaves now; "scheduled" is held (quiet hours, a limit, spacing) until scheduled_for.
console.log(message.id, message.status, message.scheduled_for)
```

**Receiving:** start from [`app/api/webhooks/isnap/route.ts`](app/api/webhooks/isnap/route.ts) and [`lib/webhook.ts`](lib/webhook.ts). They verify the raw body with `verifyWebhook`, store the event, answer 204 at once and process it afterwards; a bad signature gets 400, never 410. Keep your own history, because iSnap deletes each message at least 72 hours after recording it ([Retention](https://docs.isnap.ai/guides/receiving-messages#retention)), and match contacts by `chat_id`. Keep only your own ids in line and message metadata: line metadata stays with the line for its next owner, and message metadata travels in every event about the message.

## FAQ

### Can I try it without an iSnap account?

Yes: demo mode needs no key and sends nothing. iSnap has no sandbox; an `isnap_test_` key sends real messages ([Test keys](https://docs.isnap.ai/authentication#test-keys)).

### Do I need a Mac or an iPhone?

Not to run the inbox. Messages leave from an iSnap line: a real device iSnap runs, or your own device paired as a [BYOD line](https://docs.isnap.ai/guides/byod).

### Is there an official iMessage API from Apple?

No. Apple publishes no API for sending iMessage from a server. Its business channel is [Apple Messages for Business](https://register.apple.com/resources/messages/messaging-documentation/faq), where the customer starts the conversation through an approved provider.

### Will my messages show as blue bubbles?

On an iMessage line, yes when the recipient uses iMessage. The line's device sends SMS or RCS when it knows they are not on iMessage, and the API cannot force a service ([Services and fallback](https://docs.isnap.ai/guides/sending-messages#services-and-fallback)).

### Can I check whether a phone number has iMessage?

Yes. `lookup.check` answers yes, no or not yet known, and New conversation shows it ([Recipient lookup](https://docs.isnap.ai/guides/lookup)).

### How many messages can a line send?

Each line has rolling limits per minute, hour and day, and quiet hours in the recipient's time; replies within 24 hours use a reply lane. Read the figures from `GET /v1/lines/{id}/quota` rather than hard-coding them ([Sending limits](https://docs.isnap.ai/guides/sending-limits)).

### Can I send marketing texts? Do I need 10DLC?

Lines are for conversations, not bulk campaigns. iSnap says P2P lines need no 10DLC ([A2P vs P2P](https://www.isnap.ai/compare/a2p-vs-p2p)). iSnap marks a chat `opted_out` when the contact sends a stop keyword, and the inbox shows it and asks before you write. It does not block the send or reply for you, so get consent and keep your own opt-out list.

### Can Apple flag a line?

Yes, it can happen. iSnap reports it with the `line.apple_id_flagged` event and in line health ([Line events](https://docs.isnap.ai/webhooks/events/line)); limits and quiet hours lower the risk but cannot rule it out.

### Where are my messages stored?

iSnap deletes each message at least 72 hours after recording it. The inbox keeps its own copy in SQLite on your server, 30 days by default (`INBOX_RETENTION_DAYS`), and in memory in demo mode.

### How do I let an AI agent reply and keep a human in the loop?

Have the agent send on the same line with `@isnap/sdk` or `@isnap/sdk/chat-sdk`. The inbox shows its messages from the line's events, so people can follow and step in. See [examples/bot](examples/bot) for a small Chat SDK bot with its own webhook route.

### What does it cost?

The inbox is free. Sending needs an iSnap line: see [pricing](https://www.isnap.ai/pricing).

### How does it compare with BlueBubbles, SMS APIs and Apple Messages for Business?

| Approach | iMessage | What you run | Who writes first | Cost | Fits when |
| - | - | - | - | - | - |
| Real-device API (iSnap, used here) | Yes, with SMS or RCS fallback | Your app; iSnap runs the devices, or you pair yours | Either side; inbound-only lines wait | Paid per line | Two-way texting from your software, no Mac of your own needed. Per-line limits, no group sends, not for bulk |
| Relay on your own Mac (such as BlueBubbles) | Yes | A Mac signed in to Messages, the relay and your app | Either side | Free, open-source software, plus your own Mac | You host everything and can look after the Mac |
| SMS API (A2P) | No: SMS shows green on an iPhone. Some add business RCS. | Your app; the provider runs the network | Either side, after 10DLC registration for US local numbers | Per message, plus registration fees | Alerts, codes, high volume |
| Apple Messages for Business | A business chat, through an approved provider | Your app and the provider's platform | The customer | The provider's fees | Support that starts from your site or app |

## Built with iSnap Inbox

No public deployments yet. Built one? Add `- [Name](url) - One objective sentence.` here with a pull request.

## Contributing

Thank you for helping. See [CONTRIBUTING.md](CONTRIBUTING.md). Run `npm run check` and `npm run e2e` before you open a pull request, and use only invented data: no real names, numbers, keys or screenshots.

## Security

The key and the SDK stay on the server: `npm run leak-check` fails if SDK code, the API host or a key prefix reaches a browser bundle. Never commit `.env.local`. Report vulnerabilities through [private vulnerability reporting](https://github.com/iSnap-ai/imessage-inbox/security/advisories/new), never in a public issue.

## License and trademarks

MIT for this code ([LICENSE](LICENSE)). Maintained by iSnap, which sells the lines this inbox connects to; the iSnap API is under iSnap's own terms, and this repository grants no API access. Text only people who agreed to hear from you (TCPA and similar laws).

iMessage, iPhone, Mac and Safari are trademarks of Apple Inc., registered in the U.S. and other countries and regions. This project is not affiliated with, sponsored by or endorsed by Apple Inc.

---

<div align="center">

<a href="https://docs.isnap.ai/?utm_source=github&utm_medium=readme&utm_campaign=imessage-inbox"><img src="docs/assets/readme/closing-band.png" width="100%" alt="Real iPhones for your AI agents. Read the docs at docs.isnap.ai"></a>

**Real iPhones for your AI agents.** Read the docs at [docs.isnap.ai](https://docs.isnap.ai/?utm_source=github&utm_medium=readme&utm_campaign=imessage-inbox).

</div>
