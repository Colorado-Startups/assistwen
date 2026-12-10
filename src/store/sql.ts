// SPDX-License-Identifier: Apache-2.0
// Portable SQLite interface so the same store logic runs under Node (`node:sqlite`)
// and inside a Cloudflare Durable Object (`ctx.storage.sql`), with zero static Node imports.

export type SqlValue = string | number | null;

export interface Sql {
  all<T = Record<string, SqlValue>>(query: string, ...params: SqlValue[]): T[];
  run(query: string, ...params: SqlValue[]): void;
  transaction<T>(fn: () => T): T;
}

export interface DurableStorage {
  sql: {
    exec: (query: string, ...bindings: SqlValue[]) => { toArray(): unknown[] };
  };
  transactionSync<T>(fn: () => T): T;
}

export interface NodeDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...params: SqlValue[]): unknown[];
    run(...params: SqlValue[]): unknown;
  };
  isTransaction?: boolean;
}

/** Wraps a `node:sqlite` DatabaseSync instance as a portable `Sql` handle with savepoint-safe nesting. */
export function nodeSql(db: NodeDatabaseLike): Sql {
  let depth = 0;
  return {
    all: <T = Record<string, SqlValue>>(query: string, ...params: SqlValue[]): T[] =>
      db.prepare(query).all(...params) as T[],
    run: (query: string, ...params: SqlValue[]): void => {
      db.prepare(query).run(...params);
    },
    transaction: <T>(fn: () => T): T => {
      const outer = depth === 0 && !db.isTransaction;
      const mark = `sp_${depth}`;
      db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${mark}`);
      depth += 1;
      let result: T;
      try {
        result = fn();
      } catch (err) {
        depth -= 1;
        db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${mark}; RELEASE ${mark}`);
        throw err;
      }
      depth -= 1;
      try {
        db.exec(outer ? 'COMMIT' : `RELEASE ${mark}`);
      } catch (err) {
        if (outer && db.isTransaction) db.exec('ROLLBACK');
        throw err;
      }
      return result;
    },
  };
}

/** Wraps Cloudflare Durable Object `ctx.storage` SQLite as a portable `Sql` handle. */
export function durableSql(storage: DurableStorage): Sql {
  return {
    all: <T = Record<string, SqlValue>>(query: string, ...params: SqlValue[]): T[] =>
      storage.sql.exec(query, ...params).toArray() as T[],
    run: (query: string, ...params: SqlValue[]): void => {
      storage.sql.exec(query, ...params).toArray();
    },
    transaction: <T>(fn: () => T): T => storage.transactionSync(fn),
  };
}
