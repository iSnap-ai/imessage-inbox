import type { APIRequestContext } from '@playwright/test';
import { expect, resetDemo, test } from '../lib/conformance.ts';
import { badTimestamps, definition, errorsText } from '../lib/contract.ts';
import { cacheProblem } from '../lib/headers.ts';
import { field, hasField, LiveReader, sleep, type Block } from '../lib/sse.ts';

/**
 * The live channel, `GET /api/live`, read as raw bytes (kit/PORTING.md P-27
 * to P-31): headers, framing, the first frames, resuming, resync and the
 * keep-alive comment. Demo mode, no autoplay.
 */
const STORE_CHANGES = new Set(['message.upsert', 'chat.upsert', 'reactions', 'line.status', 'quota.invalidate', 'resync']);
const CASEY = '+12025550112'; // Android line: a reply comes with typing frames
const AVERY = '+12025550110';

const readers: LiveReader[] = [];
async function open(baseURL: string, o: Parameters<LiveReader['open']>[1] = {}): Promise<LiveReader> {
  const r = await new LiveReader().open(baseURL, o);
  readers.push(r);
  return r;
}

async function chatId(request: APIRequestContext, handle: string): Promise<string> {
  const items = (await (await request.get('/api/chats')).json()).items as { id: string; contact_handle: string; is_group: boolean }[];
  return items.find((c) => c.contact_handle === handle && !c.is_group)!.id;
}

const isBareId = (b: Block) => b.fields.length === 1 && hasField(b, 'id') && b.comments.length === 0;
const ids = (r: LiveReader) => r.blocks.filter((b) => hasField(b, 'data') && hasField(b, 'id')).map((b) => Number(field(b, 'id')));

/** The opening of every connection: retry, then the connection frame. */
async function opening(r: LiveReader): Promise<Block[]> {
  const blocks = await r.until((b) => b.length >= 2, 10_000, 'the retry and connection frames');
  expect(blocks[0]!.fields, 'first block').toEqual([['retry', '3000']]);
  const connection = blocks[1]!;
  expect(hasField(connection, 'id'), 'the connection frame has no id').toBe(false);
  expect(JSON.parse(field(connection, 'data') ?? 'null')).toMatchObject({ type: 'connection', status: { state: expect.any(String) } });
  return blocks;
}

/** Waits until no data block has arrived for `quiet` ms. */
async function settle(r: LiveReader, quiet = 1_500): Promise<void> {
  let count = -1;
  while (count !== r.blocks.length) {
    count = r.blocks.length;
    await sleep(quiet);
  }
}

test.describe('live', () => {
  test.beforeEach(async ({ request }) => {
    await resetDemo(request);
  });

  test.afterEach(() => {
    for (const r of readers.splice(0)) r.close();
  });

  test('answers with the event-stream headers, uncompressed', async ({ baseURL }) => {
    const r = await open(baseURL!, { acceptEncoding: 'gzip, deflate, br' });
    expect(r.status).toBe(200);
    const type = String(r.headers['content-type']).toLowerCase().split(';').map((s) => s.trim());
    expect(type[0]).toBe('text/event-stream');
    expect(type.slice(1)).toContain('charset=utf-8');
    expect(cacheProblem(String(r.headers['cache-control']), 'no-cache, no-transform')).toBeNull();
    // Connection is hop-by-hop: the HTTP server sets it, not the app (P-27).
    expect(String(r.headers['x-accel-buffering']).toLowerCase()).toBe('no');
    expect(r.headers['content-encoding'] ?? 'identity').toBe('identity');
    await opening(r);
  });

  test('starts with retry, a connection frame without id, then the bare id of the last change', async ({ baseURL }) => {
    const r = await open(baseURL!);
    await opening(r);
    const [, , third] = await r.until((b) => b.length >= 3, 10_000, 'the bare id');
    expect(isBareId(third!), `third block ${JSON.stringify(third)}`).toBe(true);
    expect(field(third!, 'id')).toMatch(/^\d+$/);
    for (const b of r.blocks) expect(hasField(b, 'event'), 'no frame has an event name').toBe(false);
  });

  test('a resume point that is not digits counts as none', async ({ baseURL }) => {
    for (const o of [{ lastEventId: 'abc' }, { since: '12a' }, { since: '' }]) {
      const r = await open(baseURL!, o);
      await opening(r);
      const [, , third] = await r.until((b) => b.length >= 3, 10_000, `the bare id for ${JSON.stringify(o)}`);
      expect(isBareId(third!), `${JSON.stringify(o)}: ${JSON.stringify(third)}`).toBe(true);
      r.close();
    }
  });

  test('resumes after Last-Event-ID or since, oldest first, with no duplicates', async ({ baseURL, request }) => {
    const avery = await chatId(request, AVERY);
    const a = await open(baseURL!);
    await a.until((b) => b.length >= 3, 10_000, 'the bare id');
    const start = Number(field(a.blocks[2]!, 'id'));
    await request.post('/api/demo', { data: { action: 'inbound', chat_id: avery } });
    await a.until((b) => b.some((x) => hasField(x, 'id') && hasField(x, 'data')), 15_000, 'a change after the inbound message');
    await settle(a);
    a.close();
    const seenByA = ids(a);
    expect(seenByA.length).toBeGreaterThan(0);
    expect([...seenByA].sort((x, y) => x - y), 'live changes come in seq order').toEqual(seenByA);
    const lastA = Math.max(...seenByA);
    expect(seenByA.every((s) => s > start)).toBe(true);

    // A change while nobody listens.
    await request.post('/api/demo', { data: { action: 'inbound', chat_id: avery } });
    await sleep(2_000);

    const b = await open(baseURL!, { lastEventId: String(lastA) });
    await opening(b);
    await b.until((x) => x.some((y) => hasField(y, 'data') && hasField(y, 'id')), 10_000, 'the replayed changes');
    await settle(b);
    const replayed = ids(b);
    expect(replayed.every((s) => s > lastA), `replay after ${lastA}: ${replayed}`).toBe(true);
    expect(new Set(replayed).size).toBe(replayed.length);
    expect([...replayed].sort((x, y) => x - y)).toEqual(replayed);
    expect(b.blocks.some(isBareId), 'no bare id frame after a resume point').toBe(false);
    expect(b.patches().some((p) => p.data.type === 'message.upsert'), 'the missed message is replayed').toBe(true);

    // The same point given as ?since= replays the same changes.
    const c = await open(baseURL!, { since: String(lastA) });
    await opening(c);
    await c.until((x) => ids(c).length >= replayed.length, 10_000, 'the same replay through since');
    expect(ids(c).slice(0, replayed.length)).toEqual(replayed);

    // A point at the end replays nothing.
    const d = await open(baseURL!, { since: String(Math.max(...replayed)) });
    await opening(d);
    await sleep(1_500);
    expect(ids(d)).toEqual([]);
    expect(d.blocks.some(isBareId)).toBe(false);
  });

  test('frames are unnamed data frames; store changes carry their seq, typing and connection none', async ({ baseURL, request }) => {
    const casey = await chatId(request, CASEY);
    const r = await open(baseURL!);
    await r.until((b) => b.length >= 3, 10_000, 'the bare id');
    await request.post('/api/demo', { data: { action: 'inbound', chat_id: casey } });
    await r.until(() => r.patches().some((p) => p.data.type === 'message.upsert'), 20_000, 'the inbound message');
    await settle(r);
    const livePatch = definition('LivePatch');
    const types = new Set<string>();
    for (const b of r.blocks) {
      expect(hasField(b, 'event'), `no event name: ${JSON.stringify(b)}`).toBe(false);
      if (!hasField(b, 'data')) continue;
      const data = JSON.parse(b.fields.filter(([k]) => k === 'data').map(([, v]) => v).join('\n'));
      types.add(data.type);
      expect(livePatch(data), `${data.type}: ${errorsText(livePatch)}`).toBe(true);
      expect(badTimestamps(data), data.type).toEqual([]);
      if (STORE_CHANGES.has(data.type)) expect(field(b, 'id'), `${data.type} carries an id`).toMatch(/^\d+$/);
      else expect(hasField(b, 'id'), `${data.type} carries no id`).toBe(false);
    }
    expect([...types]).toEqual(expect.arrayContaining(['connection', 'typing', 'message.upsert', 'chat.upsert']));
  });

  test('a demo reset sends resync with the id of the last change', async ({ baseURL, request }) => {
    const r = await open(baseURL!);
    await r.until((b) => b.length >= 3, 10_000, 'the bare id');
    await resetDemo(request);
    await r.until(() => r.patches().some((p) => p.data.type === 'resync'), 15_000, 'the resync frame');
    const block = r.blocks.find((b) => field(b, 'data') !== undefined && JSON.parse(field(b, 'data')!).type === 'resync')!;
    expect(field(block, 'id')).toMatch(/^\d+$/);
    const fresh = await open(baseURL!);
    const [, , bare] = await fresh.until((b) => b.length >= 3, 10_000, 'the bare id after the reset');
    expect(Number(field(block, 'id'))).toBeLessThanOrEqual(Number(field(bare!, 'id')));
  });

  test('after a reset the seq keeps counting, so a resume point older than the log gets resync', async ({ baseURL }) => {
    // beforeEach reset the demo: the log now starts after the seqs of the boot
    // before it (P-61), so since=1 is older than the log (P-28).
    const fresh = await open(baseURL!);
    const [, , bare] = await fresh.until((b) => b.length >= 3, 10_000, 'the bare id');
    const last = Number(field(bare!, 'id'));
    expect(last, 'the log holds the boot after the reset').toBeGreaterThan(1);
    const r = await open(baseURL!, { since: '1' });
    await opening(r);
    const [, , third] = await r.until((b) => b.length >= 3, 10_000, 'the answer to since=1');
    expect(JSON.parse(field(third!, 'data') ?? 'null'), `third block ${JSON.stringify(third)}`).toEqual({ type: 'resync' });
    expect(Number(field(third!, 'id'))).toBe(last);
  });

  test('a resume point past the end of the log, of another database, gets resync', async ({ baseURL }) => {
    const fresh = await open(baseURL!);
    await settle(fresh);
    const [, , bare] = fresh.blocks;
    const last = Math.max(Number(field(bare!, 'id')), ...ids(fresh));
    for (const o of [{ since: String(last + 1_000) }, { lastEventId: '9'.repeat(30) }]) {
      const r = await open(baseURL!, o);
      await opening(r);
      const [, , third] = await r.until((b) => b.length >= 3, 10_000, `the answer to ${JSON.stringify(o)}`);
      expect(JSON.parse(field(third!, 'data') ?? 'null'), `third block ${JSON.stringify(third)}`).toEqual({ type: 'resync' });
      expect(Number(field(third!, 'id'))).toBe(last);
      r.close();
    }
  });

  test('sends a comment at least every 15 s', async ({ baseURL }) => {
    test.setTimeout(45_000);
    const r = await open(baseURL!);
    await opening(r);
    const blocks = await r.until((b) => b.some((x) => x.comments.length > 0 && x.fields.length === 0), 16_000, 'a comment line');
    expect(blocks.find((x) => x.comments.length > 0)!.at).toBeLessThanOrEqual(16_000);
  });
});
