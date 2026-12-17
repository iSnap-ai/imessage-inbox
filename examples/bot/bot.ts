/**
 * Optional example (O17): an auto-reply bot on one iSnap line, built with the
 * Chat SDK adapter from @isnap/sdk/chat-sdk. It is a separate program with its
 * own webhook route and its own subscription: the inbox does not use it.
 *
 * - Text only: the adapter refuses files and cards with no text.
 * - Only message.received reaches the handler; every other event is acknowledged.
 * - A delivery with a bad signature gets 401 from the adapter and reaches no handler.
 *
 * Every reply reaches a real person. Point this at a line you test with, and
 * never at a line whose contacts did not ask for automatic answers.
 *
 *   cd examples/bot && npm install
 *   ISNAP_API_KEY=... ISNAP_WEBHOOK_SECRET=whsec_... npm start
 */
import { createServer } from 'node:http';
import { Chat } from 'chat';
import { createMemoryState } from '@chat-adapter/state-memory';
import { createISnapAdapter } from '@isnap/sdk/chat-sdk';

const PATH = '/webhooks/isnap-bot';
const port = Number(process.env.PORT ?? 3010);

const adapter = createISnapAdapter({
  // ISNAP_API_KEY and ISNAP_WEBHOOK_SECRET are read from the environment and never logged.
  onUnsupported: (info) => console.log('not applied', { capability: info.capability, reason: info.reason }),
});

const bot = new Chat({
  userName: 'inbox-example-bot',
  adapters: { isnap: adapter },
  state: createMemoryState(), // lost on restart: use a persistent state adapter in production
});

// Every iSnap chat is a conversation between a line and one contact.
bot.onDirectMessage(async (thread) => {
  await thread.post('Thanks for your message. A person will answer soon.');
});

createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== PATH) {
    res.writeHead(404).end();
    return;
  }
  // The adapter verifies the signature over the exact bytes received.
  const body = Buffer.concat(await Array.fromAsync(req as AsyncIterable<Buffer>));
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  const answer = await bot.webhooks.isnap(new Request(`http://localhost${PATH}`, { method: 'POST', headers, body }));
  res.writeHead(answer.status, Object.fromEntries(answer.headers));
  res.end(Buffer.from(await answer.arrayBuffer()));
}).listen(port, () => console.log(`Bot listening on http://localhost:${port}${PATH}`));
