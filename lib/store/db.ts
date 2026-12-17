import 'server-only';
import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export type DB = Database.Database;

/** Opens the SQLite store: a file under `dataDir`, or memory when null. */
export function openDatabase(dataDir: string | null): DB {
  let file = ':memory:';
  if (dataDir) {
    mkdirSync(dataDir, { recursive: true });
    file = path.join(dataDir, 'inbox.sqlite');
  }
  const db = new Database(file);
  db.exec(readFileSync(path.join(process.cwd(), 'lib/store/schema.sql'), 'utf8'));
  return db;
}
