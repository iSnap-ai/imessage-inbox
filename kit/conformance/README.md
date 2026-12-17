# Conformance suite

The tests every version of the iSnap iMessage inbox passes: the inbox in a
browser (Playwright, axe), the server API against `../contract/routes.json`
and `../schemas/view.schema.json` (ajv), the live channel, the site headers,
sign-in, and live mode against a fake iSnap on 127.0.0.1. Made-up data only;
nothing leaves the machine and nothing is sent.

```sh
node kit/conformance/run.mjs --server "<the command that starts your server>"
```

Node.js 24. The runner installs this folder's packages and Chromium on first
use, starts your server for each suite with the suite's environment and
`PORT`, and stops it afterwards. `../PORTING.md` P-69 to P-75 give the
options, the suites and projects, the named skips (`conformance-skips.json`)
and the fake iSnap.
