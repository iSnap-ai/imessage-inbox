# Bot example (optional)

A small auto-reply bot on one iSnap line, built with the Chat SDK adapter that ships in `@isnap/sdk` (`@isnap/sdk/chat-sdk`, peer dependency `chat` 4). It is not part of the inbox and is not installed with it.

- It answers text only, and only to `message.received`.
- It has its own route (`/webhooks/isnap-bot`) and needs its own webhook subscription, with its own signing secret.
- A delivery with a bad signature gets `401` from the adapter.

```sh
cd examples/bot
npm install
ISNAP_API_KEY=... ISNAP_WEBHOOK_SECRET=whsec_... npm start
```

Every reply reaches a real person, even with an `isnap_test_` key. Use a line you test with.
