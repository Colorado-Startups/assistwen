// SPDX-License-Identifier: Apache-2.0
// Opens and initializes the local Node SQLite database with FTS5 schema and action logging.

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeSql } from './sql.ts';
import type { Sql } from './sql.ts';
import { SCHEMA_VERSION } from './schema-statements.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Resolves the package root from either `src/...` (2 levels) or `dist/src/...` (3 levels). */
export function findPackageRoot(fromUrl: string): string {
  const twoUp = join(dirname(fileURLToPath(fromUrl)), '..', '..');
  if (existsSync(join(twoUp, 'package.json'))) return twoUp;
  const threeUp = join(twoUp, '..');
  return existsSync(join(threeUp, 'package.json')) ? threeUp : twoUp;
}

const DB_PATH = join(findPackageRoot(import.meta.url), 'data', 'mail.db');

export type DB = DatabaseSync;

export interface OpenedSql {
  db: DB;
  sql: Sql;
  close: () => void;
}

function readSchemaVersion(db: DB): string | null {
  const hasMeta = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get();
  if (!hasMeta) return null;
  const row = db
    .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
    .get() as { value?: unknown } | undefined;
  return typeof row?.value === 'string' ? row.value : null;
}

export function openDb(path: string = DB_PATH): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    // Per-connection setting; takes no write lock and resets to OFF on each new connection.
    db.exec('PRAGMA foreign_keys = ON');
    if (readSchemaVersion(db) !== SCHEMA_VERSION) {
      db.exec(readFileSync(join(HERE, 'schema.sql'), 'utf8'));
    }
  } catch (err) {
    db.close();
    throw err;
  }
  // Restrict on-disk correspondence index to owner read/write only.
  if (path !== ':memory:') {
    try { chmodSync(path, 0o600); } catch { /* best effort */ }
  }
  return db;
}

/** Opens the local SQLite database and returns both the raw `DatabaseSync` and portable `Sql` adapter. */
export function openSql(path: string = DB_PATH): OpenedSql {
  const db = openDb(path);
  return {
    db,
    sql: nodeSql(db),
    close: () => db.close(),
  };
}

export function logAction(
  db: DB, kind: string, target: string, detail?: string, ok = true,
): void {
  db.prepare(
    'INSERT INTO actions (at, kind, target, detail, ok) VALUES (?, ?, ?, ?, ?)',
  ).run(new Date().toISOString(), kind, target, detail ?? null, ok ? 1 : 0);
}
