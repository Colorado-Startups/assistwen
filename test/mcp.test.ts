import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/store/db.ts';
import { buildServer } from '../src/mcp/server.ts';

test('buildServer creates the mailadriel MCP server cleanly over an in-memory store', () => {
  const db = openDb(':memory:');
  const server = buildServer(db);
  assert.ok(server);
  db.close();
});
