<!--
README template for every version of the iSnap iMessage inbox except the
reference (which keeps its own README and carries only the Versions table).

How to use it:
- Copy this file to README.md at the root of your repository and copy
  kit/readme/images/ to docs/images/ (README images must be outside kit/:
  link them by relative path).
- Keep the sections in this order. Replace every {{PLACEHOLDER}} and every
  "STACK:" comment with text written for your stack; delete the comments.
- Copy the shared text word for word: the Versions table (mark your row
  "(this repository)"), the test-key warning, "Why the UI is prebuilt", the
  three shared FAQ entries, "Related" and the licence section.
- Name no competitors, use no Apple or framework logos, and make no "first",
  "only" or "the only" claims. Claim no host or tool works unless you tested
  it: give requirements instead.

Placeholders:
- {{LANGUAGE}}       the language, as searched: Python, PHP, Java, C#, Go, Rust
- {{STACK}}          the framework or platform: FastAPI, Laravel, Spring Boot, ASP.NET Core, net/http, Axum
- {{REPO_NAME}}      this repository's name: imessage-inbox-<suffix>
- {{H1}}             the H1 given for your stack
- {{REGISTRY}}       the package registry of your stack: PyPI, Packagist, Maven Central, NuGet, the Go module proxy, crates.io
- {{CLIENT_PATH}}    the folder of the in-repo iSnap client
- {{VERIFY_PATH}}    the file of the webhook verifier
- {{PORT_DEFAULT}}   the port your server listens on when PORT is unset

The images are shared by every version and name no stack (hero.png,
social-preview.png, conversation-*.png, inbox-demo-*.png, closing-band.png).
Upload social-preview.png as the repository's social preview.
-->

<div align="center">

<a href="#quick-start"><img src="docs/images/hero.png" width="100%" alt="iSnap Inbox banner for {{LANGUAGE}}: The open-source iMessage inbox, built on the iSnap API, with iMessage, RCS and SMS from real iPhones, beside a sample conversation marked Delivered"></a>

# {{H1}}

</div>

<!-- STACK: 2 or 3 sentences written for this stack, using "send iMessage from {{LANGUAGE}}" and "iMessage API {{LANGUAGE}}". Say it is the same open-source inbox as the other versions, on the iSnap API, and that it opens in demo mode with made-up data and no key. -->

## Send an iMessage from {{LANGUAGE}}

<!-- STACK: a short code block in your language using the in-repo client, taken from examples/send-message. Then one sentence: the client is in {{CLIENT_PATH}}, and it is not an official SDK (see the FAQ). -->

> [!WARNING]
> In live mode every send reaches a real person, **even with an `isnap_test_` key**: iSnap has no simulated send.

## Versions

The same inbox, with the same web UI, API and tests, in several languages:

| Language | Stack | Repository |
| - | - | - |
| TypeScript | Next.js 16, official `@isnap/sdk` | [iSnap-ai/imessage-inbox](https://github.com/iSnap-ai/imessage-inbox) |
| Python | FastAPI, httpx2 | [iSnap-ai/imessage-inbox-python](https://github.com/iSnap-ai/imessage-inbox-python) |
| PHP | Laravel | [iSnap-ai/imessage-inbox-laravel](https://github.com/iSnap-ai/imessage-inbox-laravel) |
| Java | Spring Boot 4 | [iSnap-ai/imessage-inbox-spring-boot](https://github.com/iSnap-ai/imessage-inbox-spring-boot) |
| C# | ASP.NET Core, .NET 10 | [iSnap-ai/imessage-inbox-dotnet](https://github.com/iSnap-ai/imessage-inbox-dotnet) |
| Go | net/http, one binary | [iSnap-ai/imessage-inbox-go](https://github.com/iSnap-ai/imessage-inbox-go) |
| Rust | Axum, one binary | [iSnap-ai/imessage-inbox-rust](https://github.com/iSnap-ai/imessage-inbox-rust) |

<!-- Mark your row: append " (this repository)" to its Repository cell. -->

## Quick start

<!-- STACK: at most 3 commands that start the server in demo mode (clone, install, run), with the version of the toolchain needed. Then: -->

Open http://localhost:{{PORT_DEFAULT}}. With no settings it opens in demo mode: made-up lines and contacts, no call to iSnap, nothing sent. **Simulate a reply** makes a contact answer. About one send in ten fails on purpose, to show failures (`DEMO_FAIL_RATE=0` turns that off).

### Connect your iSnap line

1. Create an API key in the [iSnap dashboard](https://platform.isnap.ai), for this deployment only. Your account needs an active line ([Getting a line](https://docs.isnap.ai/guides/getting-a-line)).
2. Set `INBOX_MODE=live`, `ISNAP_API_KEY` and `APP_PASSWORD`. Live mode does not start without a password of at least 16 characters, also on your own machine: `openssl rand -base64 24` makes one. When the server listens on every interface, as the Docker image does, every machine of its network can reach it. The key stays on the server: the browser never sees it.
3. Start the server again.

<!-- STACK: where settings go for this stack (an env file, environment variables), in one sentence. -->

## Receive messages: event stream in development, signed webhooks in production

With no signing secret, the server reads iSnap's event stream, which needs no public URL. In production, subscribe a webhook to `https://<your host>/api/webhooks/isnap` and set `ISNAP_WEBHOOK_SECRET`: the server verifies each delivery's signature on the raw body, stores the event, answers 204 at once and processes it afterwards. A bad signature gets 400, never 410 (a 410 turns the subscription off). Each event is applied once, by `event_id` ([Webhooks overview](https://docs.isnap.ai/webhooks/overview)).

<!-- STACK: the command that creates the webhook subscription in this repository, then the verify snippet in your language (from examples/verify-webhook, or the core lines of {{VERIFY_PATH}}). -->

## Screenshots

<p align="center">
  <img src="docs/images/inbox-demo-dark.png" width="600" alt="iSnap Inbox for {{LANGUAGE}} in demo mode on a desktop: lines, the conversation list, an iMessage thread with two held messages, and the contact panel">
  <img src="docs/images/inbox-demo-phone.png" width="173" alt="iSnap Inbox for {{LANGUAGE}} in demo mode on a phone: one iMessage thread with held messages and the composer">
  <br><sub>Demo mode, made-up contacts. Nothing is sent until you add a key.</sub>
</p>

## Configuration

Every version reads the same settings.

| Name | Values | Default |
| - | - | - |
| `INBOX_MODE` | `demo`, `live`. Live only when exactly `live`; a key on its own stays in demo. | `demo` |
| `ISNAP_API_KEY` | key | required in live mode |
| `ISNAP_BASE_URL` | URL of the iSnap API; `http://` only for 127.0.0.1, localhost or [::1] | the official API |
| `ISNAP_LINE_IDS` | comma-separated line ids to show (a display filter, not a security boundary) | all lines |
| `ISNAP_EVENTS` | `auto`, `stream`, `webhook`; `auto` = webhook when a secret is set, else stream | `auto` |
| `ISNAP_WEBHOOK_SECRET` | comma-separated `whsec_…`, for a rotation | none |
| `ISNAP_FEED_POLL_SECONDS` | seconds between catch-up reads in webhook mode | 300 |
| `APP_PASSWORD` | the sign-in password; live mode needs at least 16 characters (`openssl rand -base64 24`) | required in live mode; empty in demo mode: no sign-in |
| `APP_SESSION_SECRET` | 32 characters or more to sign sessions (`openssl rand -base64 32`); a shorter one is refused | derived from `APP_PASSWORD` |
| `INBOX_DATA_DIR` | folder holding the database (`inbox.sqlite`, or `demo.sqlite` in demo mode) | none in demo mode, `./data` in live mode |
| `INBOX_RETENTION_DAYS` | days of messages kept | 30 |
| `INBOX_READ_RECEIPTS` | `open`, `manual` | `open` |
| `INBOX_ARCHIVE_ATTACHMENTS` | `true` keeps a copy of received files | off |
| `INBOX_MAX_UPLOAD_BYTES` | bytes | 100000000 |
| `CHAT_SYNC_MAX` | chats read at the first sync | 500 |
| `DEMO_SEED` | integer | 1 |
| `DEMO_SPEED` | number, floor 0.1 | 1 |
| `DEMO_AUTOPLAY` | on unless `false` | on |
| `DEMO_FAIL_RATE` | 0 to 1 | 0.1 |
| `INBOX_ENV` | `production` marks the session cookie `Secure` (for HTTPS) | unset |
| `PORT` | listen port | {{PORT_DEFAULT}} |

In live mode the server refuses to start without a key, without an `APP_PASSWORD` of at least 16 characters, or with webhook events and no secret.

<!-- STACK: remove the INBOX_ARCHIVE_ATTACHMENTS row if this version leaves the archive out (see "Not in this version yet"). -->

## Architecture

<!-- STACK: where each part lives in this repository, as a short tree: routes, the iSnap client ({{CLIENT_PATH}}), the webhook receiver and verifier ({{VERIFY_PATH}}), the event stream, the event pipeline, the store (SQLite, kit/schema.sql), the background jobs, the demo backend, and kit/. -->

## Deploy

<!-- STACK: the requirements (one long-running process, a volume for INBOX_DATA_DIR, APP_PASSWORD with the command that makes one, the webhook subscription), the Dockerfile, and only the setups that were actually tested. -->

## Tests

<!-- STACK: the command for the unit tests. -->

The conformance suite in `kit/conformance` runs the same browser, API, live-channel, header and sign-in tests against every version. `scripts/conformance.sh` starts this server in demo mode, with a password, and in live mode against a fake iSnap on 127.0.0.1, and runs Playwright with one worker. It needs Node.js 24; the first run installs the suite's packages and Chromium. Nothing leaves your machine and nothing is sent.

## Why the UI is prebuilt

The web UI in `kit/ui` is the same in every version. It is built from the React components of the reference version, [iSnap-ai/imessage-inbox](https://github.com/iSnap-ai/imessage-inbox) (TypeScript, Next.js), and copied here byte for byte with the rest of the kit; `kit/KIT_VERSION` names the commit. This server serves it from `kit/ui` and implements the same JSON API and live channel, written down in `kit/PORTING.md` and checked by the conformance suite. The server code is plain {{LANGUAGE}}: fork it and change it like any {{STACK}} app.

To change the UI, change the components in the reference, run `npm run build:spa` there, and copy the kit again with `scripts/export-kit.sh <this repository>/kit`. Never edit `kit/` by hand.

## Not in this version yet

<!-- STACK: what this version leaves out, for example the attachment archive (INBOX_ARCHIVE_ATTACHMENTS) or the webhook admin actions (replay, turn on, catch up now). Write "Nothing: every feature of the reference is here." when that is true. -->

## FAQ

<!-- STACK: 4 questions for this stack, then the three below. -->

### Is this an official iSnap SDK?

No. The client in `{{CLIENT_PATH}}` is a minimal client for the parts of the iSnap API this inbox uses ([kit/isnap/operations.json](kit/isnap/operations.json); the full [API reference](https://docs.isnap.ai)). It is not an official iSnap SDK; the official SDK is [`@isnap/sdk`](https://www.npmjs.com/package/@isnap/sdk) for TypeScript. Nothing is published to {{REGISTRY}}; copy the folder.

### Can I try it without an iSnap account?

Yes: demo mode needs no key and sends nothing. iSnap has no sandbox; an `isnap_test_` key sends real messages ([Test keys](https://docs.isnap.ai/authentication#test-keys)).

### Do I need a Mac or an iPhone?

Not to run the inbox. Messages leave from an iSnap line: a real device iSnap runs, or your own device paired as a [BYOD line](https://docs.isnap.ai/guides/byod).

## Related

- The other versions of this inbox: see [Versions](#versions).
- [docs.isnap.ai](https://docs.isnap.ai): the iSnap API, webhooks and lines.
- [`@isnap/sdk`](https://www.npmjs.com/package/@isnap/sdk): the official SDK, for TypeScript.

## License and trademarks

MIT for this code ([LICENSE](LICENSE)). The bundled web UI includes third-party libraries under their own licences: see [kit/ui/THIRD_PARTY_LICENSES.txt](kit/ui/THIRD_PARTY_LICENSES.txt). Maintained by iSnap, which sells the lines this inbox connects to; the iSnap API is under iSnap's own terms, and this repository grants no API access. Text only people who agreed to hear from you (TCPA and similar laws).

iMessage, iPhone, Mac and Safari are trademarks of Apple Inc., registered in the U.S. and other countries and regions. This project is not affiliated with, sponsored by or endorsed by Apple Inc.

---

<div align="center">

<a href="https://docs.isnap.ai/?utm_source=github&utm_medium=readme&utm_campaign={{REPO_NAME}}"><img src="docs/images/closing-band.png" width="100%" alt="Real iPhones for your AI agents. Read the docs at docs.isnap.ai"></a>

</div>
