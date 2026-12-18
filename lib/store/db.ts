import 'server-only';
import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export type DB = Database.Database;

/** Demo and live data never share a file: the same folder can serve a demo first and a live inbox later (P-59). */
export const databaseFile = (mode: 'demo' | 'live'): string => (mode === 'demo' ? 'demo.sqlite' : 'inbox.sqlite');

/** Opens the SQLite store: a file under `dataDir`, or memory when null. */
export function openDatabase(dataDir: string | null, name = databaseFile('live')): DB {
  let file = ':memory:';
  if (dataDir) {
    mkdirSync(dataDir, { recursive: true });
    file = path.join(/* turbopackIgnore: true */ dataDir, name); // a folder of the user's: nothing of it belongs in the build
  }
  const db = new Database(file);
  // kit/schema.sql is the one schema, shared with the other versions of this inbox.
  db.exec(readFileSync(path.join(process.cwd(), 'kit/schema.sql'), 'utf8'));
  return db;
}
