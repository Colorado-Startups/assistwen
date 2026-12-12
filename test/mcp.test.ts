import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { findPackageRoot, openDb } from '../src/store/db.ts';
import { buildServer } from '../src/mcp/server.ts';

test('buildServer creates the assistwen MCP server cleanly over an in-memory store with tool annotations', async () => {
  const db = openDb(':memory:');
  const server = buildServer(db);
  assert.ok(server);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const { tools } = await client.listTools();
  assert.equal(tools.length, 8);
  const byName = new Map(tools.map((t) => [t.name, t]));
  for (const ro of ['search', 'sender_history', 'get_thread', 'list_reply_queue', 'get_coach']) {
    const tool = byName.get(ro);
    assert.ok(tool?.annotations, `${ro} should declare annotations`);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.idempotentHint, true);
    assert.equal(tool.annotations.openWorldHint, false);
  }
  for (const rw of ['save_draft', 'classify_sender', 'apply_tag']) {
    const tool = byName.get(rw);
    assert.ok(tool?.annotations, `${rw} should declare annotations`);
    assert.equal(tool.annotations.readOnlyHint, false);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.openWorldHint, false);
  }

  await Promise.all([client.close(), server.close()]);
  db.close();
});

test('findPackageRoot resolves root from both src/ and dist/src/ module paths', () => {
  const expected = resolve('.');
  assert.equal(findPackageRoot(pathToFileURL(join(expected, 'src/mcp/server.ts')).href), expected);
  assert.equal(findPackageRoot(pathToFileURL(join(expected, 'dist/src/mcp/server.js')).href), expected);
  assert.ok(existsSync(join(expected, 'coaches/email-responder.md')));
});
