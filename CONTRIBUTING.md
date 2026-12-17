# Contributing

Thank you for improving this inbox. It is a reference: correct use of iSnap comes first, then code that is easy to read, then looks.

## Set up

```sh
npm install
npm run dev        # demo mode: fictional data, no key, no network call to iSnap
```

Node.js 24 (`.nvmrc`); 22.12 or later works (better-sqlite3 and Vitest need it).

## Before you open a pull request

```sh
npm run check      # lint, typecheck, unit and contract tests, coverage check, build, built UI, leak check
npm run e2e        # end-to-end, demo mode, at 1440 px and 390 px (kit/conformance, after npm run build)
```

`npm run conformance` runs the whole conformance suite that every version of the inbox passes (demo, sign-in, and live mode against a fake iSnap on 127.0.0.1); `npm run conformance:spa` runs it through `scripts/serve-spa.mjs`, which serves the built UI (`kit/ui`) the way the other versions do. After changing a component, run `npm run build:spa` and commit `kit/ui`.

Both run in CI with no secrets. No test may reach the network: `tests/setup/no-network.ts` blocks every host but localhost, and the live adapter is tested through the SDK's `fetch` option with canned responses.

## Rules

- **No real data.** No real names, phone numbers, photos, keys or screenshots, anywhere: code, fixtures, tests, docs, commits. Use invented names, numbers from +1 202 555-0100 to 0199, and `example.com` addresses. Screenshots come only from demo mode (`npm run screenshots`).
- **Fixtures look like iSnap.** Ids use iSnap's formats with fake values (`line_`, `chat_`, `msg_`, `att_`, `evt_` plus 25 letters or digits; a 32-hex `trace_id`), and events use the six-field envelope (`event_id`, `event_type`, `api_version: "v1"`, `created_at`, `trace_id`, `data` with `metadata` and `line_metadata`). Demo capability fixtures follow the docs' device-feature rules (see `kit/demo/fixtures.json`).
- **Never send to test.** Not a message, a reaction, a read receipt, a typing indicator or a contact card. `isnap_test_` keys are real.
- **New runtime dependencies need a reason** in the pull request. The current ones: Next.js and React, `@isnap/sdk` (pinned), `better-sqlite3`, `libphonenumber-js`, `server-only`.
- **Keep the kit in step.** `kit/` is shared with the other versions of this inbox. After changing a route, a view in `lib/view.ts` or behaviour the vectors pin, run `npm run kit:contract` and `npm run kit:vectors` and commit the result: `npm run check` fails on contract drift, and the unit tests replay every vector.
- **Keep `docs/isnap-coverage.md` in step.** `npm run coverage-check` fails when a route string in `lib/backend/isnap/**` is missing from it.
- **Keep the SDK on the server.** Import `@isnap/sdk` only in `lib/backend/isnap/**` and `scripts/**`.
- **Log ids only** through `lib/log.ts`.
- **Wording** lives in `lib/copy/*`; colours and sizes in `styles/theme.css`.

## Security issues

Do not open a public issue. Write to the maintainers privately (support@isnap.ai) with the details.
