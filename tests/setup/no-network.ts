/**
 * No test may call the real iSnap API (spec §9). Any fetch to a host other
 * than localhost throws. Tests that exercise the live adapter pass their own
 * fake `fetch` to the SDK through its `fetch` option.
 */
const realFetch = globalThis.fetch;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new Error(`Network access is blocked in tests: ${url.hostname}`);
  }
  return realFetch(input, init);
}) as typeof fetch;
