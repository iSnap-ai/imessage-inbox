import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSession, verifySession } from '@/lib/auth';
import { databaseFile, openDatabase } from '@/lib/store/db';
import { Store } from '@/lib/store/queries';
import { chat, line, LINE, testDeps } from '../helpers/runtime';

describe('the conversation list search (P-34)', () => {
  function people() {
    const { store } = testDeps();
    store.saveLineList([line()]);
    const add = (n: number, name: string | null) => {
      const handle = `+120255501${10 + n}`;
      store.upsertChat(chat({ id: `chat_Search${String(n).padStart(19, '0')}`, contact_handle: handle }));
      if (name) store.setContactName(LINE, handle, name);
    };
    ['Avery Example', 'Жанна Example', '李 Example', null].forEach((name, i) => add(i, name));
    return (search: string) => store.listChats({ search }).items.map((c) => c.contact_name ?? c.contact_handle);
  }

  it('a term in another alphabet matches names only, never every chat', () => {
    const find = people();
    expect(find('李')).toEqual(['李 Example']);
    expect(find('Жанна')).toEqual(['Жанна Example']);
    expect(find('жан')).toEqual([]); // SQLite folds A to Z only: the name has to be typed as it is written
    expect(find('王')).toEqual([]);
  });

  it('names in any case of A to Z, and numbers with their signs left out', () => {
    const find = people();
    expect(find('AVERY')).toEqual(['Avery Example']);
    expect(find('(202) 555-0113')).toEqual(['+12025550113']);
    expect(find('example').length).toBe(3);
    expect(find('  ').length).toBe(4);
  });
});

describe('the database file (P-59)', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('demo and live mode never share one under INBOX_DATA_DIR', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'inbox-db-'));
    dirs.push(dir);
    const demo = new Store(openDatabase(dir, databaseFile('demo')));
    demo.saveLineList([line()]);
    const live = new Store(openDatabase(dir, databaseFile('live')));
    expect(live.knownLineIds().size).toBe(0);
    demo.db.close();
    live.db.close();
    expect(readdirSync(dir).filter((f) => f.endsWith('.sqlite')).sort()).toEqual(['demo.sqlite', 'inbox.sqlite']);
    expect(existsSync(path.join(dir, 'inbox.sqlite'))).toBe(true);
  });
});

describe('a session cookie (P-17)', () => {
  it('has exactly two parts, and digits beyond any number are only refused', async () => {
    const token = await createSession('k'.repeat(32));
    expect(await verifySession(token, 'k'.repeat(32))).toBe(true);
    for (const bad of [`${token}.x`, `${token}.`, '9'.repeat(5_000) + '.AAAA', `${'9'.repeat(5_000)}.${token.split('.')[1]}`]) expect(await verifySession(bad, 'k'.repeat(32))).toBe(false);
  });
});
