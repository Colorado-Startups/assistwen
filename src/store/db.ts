import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DB_PATH = join(HERE, '..', '..', 'data', 'mail.db');

export type DB = DatabaseSync;

export function openDb(path: string = DB_PATH): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(readFileSync(join(HERE, 'schema.sql'), 'utf8'));
  // Restrict on-disk correspondence index to owner read/write only.
  if (path !== ':memory:') {
    try { chmodSync(path, 0o600); } catch { /* best effort */ }
  }
  return db;
}

export function logAction(
  db: DB, kind: string, target: string, detail?: string, ok = true,
): void {
  db.prepare(
    'INSERT INTO actions (at, kind, target, detail, ok) VALUES (?, ?, ?, ?, ?)',
  ).run(new Date().toISOString(), kind, target, detail ?? null, ok ? 1 : 0);
}
