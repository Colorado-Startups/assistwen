import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findPackageRoot, openDb } from '../src/store/db.ts';
import { buildServer } from '../src/mcp/server.ts';

test('buildServer creates the assistwen MCP server cleanly over an in-memory store', () => {
  const db = openDb(':memory:');
  const server = buildServer(db);
  assert.ok(server);
  db.close();
});

test('findPackageRoot resolves root from both src/ and dist/src/ module paths', () => {
  const expected = resolve('.');
  assert.equal(findPackageRoot(pathToFileURL(join(expected, 'src/mcp/server.ts')).href), expected);
  assert.equal(findPackageRoot(pathToFileURL(join(expected, 'dist/src/mcp/server.js')).href), expected);
  assert.ok(existsSync(join(expected, 'coaches/email-responder.md')));
});
