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

test('classify_sender defaults never_unsubscribe to 0, preserves existing flag when omitted, and lowercases address', async () => {
  const db = openDb(':memory:');
  const server = buildServer(db);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    type SenderRow = {
      addr: string;
      domain: string;
      class_override: string | null;
      never_unsubscribe: number;
      notes: string | null;
    };

    // New sender without neverUnsubscribe inserts 0 instead of throwing SQLITE_CONSTRAINT_NOTNULL.
    const first = await client.callTool({
      name: 'classify_sender',
      arguments: { address: 'Alice@Example.COM', senderClass: 'personal' },
    });
    assert.equal(first.isError, undefined);

    const row1 = db
      .prepare('SELECT addr, domain, class_override, never_unsubscribe, notes FROM senders WHERE addr = ?')
      .get('alice@example.com') as SenderRow;
    assert.deepEqual({ ...row1 }, {
      addr: 'alice@example.com',
      domain: 'example.com',
      class_override: 'personal',
      never_unsubscribe: 0,
      notes: null,
    });

    // Explicitly set neverUnsubscribe = true on lowercase address.
    const second = await client.callTool({
      name: 'classify_sender',
      arguments: { address: 'alice@example.com', neverUnsubscribe: true },
    });
    assert.equal(second.isError, undefined);

    const row2 = db
      .prepare('SELECT addr, domain, class_override, never_unsubscribe, notes FROM senders WHERE addr = ?')
      .get('alice@example.com') as SenderRow;
    assert.equal(row2.never_unsubscribe, 1);
    assert.equal(row2.class_override, 'personal');

    // Mixed-case update omitting neverUnsubscribe and senderClass updates the same row and preserves both.
    const third = await client.callTool({
      name: 'classify_sender',
      arguments: { address: 'ALICE@EXAMPLE.COM', notes: 'VIP partner' },
    });
    assert.equal(third.isError, undefined);

    const countRow = db.prepare('SELECT COUNT(*) AS count FROM senders').get() as { count: number };
    assert.equal(countRow.count, 1);
    const row3 = db
      .prepare('SELECT addr, domain, class_override, never_unsubscribe, notes FROM senders WHERE addr = ?')
      .get('alice@example.com') as SenderRow;
    assert.deepEqual({ ...row3 }, {
      addr: 'alice@example.com',
      domain: 'example.com',
      class_override: 'personal',
      never_unsubscribe: 1,
      notes: 'VIP partner',
    });

    // Explicit false clears never_unsubscribe back to 0.
    const fourth = await client.callTool({
      name: 'classify_sender',
      arguments: { address: 'alice@example.com', neverUnsubscribe: false },
    });
    assert.equal(fourth.isError, undefined);

    const row4 = db
      .prepare('SELECT never_unsubscribe FROM senders WHERE addr = ?')
      .get('alice@example.com') as { never_unsubscribe: number };
    assert.equal(row4.never_unsubscribe, 0);
  } finally {
    await Promise.all([client.close(), server.close()]);
    db.close();
  }
});
