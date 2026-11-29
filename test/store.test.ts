import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, logAction } from '../src/store/db.ts';
import { upsertMessage, threadKeyFor, senderHistory, ownerHasRepliedTo, search } from '../src/store/messages.ts';
import type { MessageRow } from '../src/store/messages.ts';

function db() {
  const d = openDb(':memory:');
  d.prepare("INSERT INTO accounts (id,address,kind) VALUES ('primary','alias@example.com','imap')").run();
  d.prepare("INSERT INTO accounts (id,address,kind) VALUES ('legacy','legacy@example.com','imap')").run();
  return d;
}

const msg = (o: Partial<MessageRow>): MessageRow => ({
  accountId: 'legacy', messageId: '<a@x>', threadKey: 'hello', fromAddr: 'jane@example.com',
  toAddrs: ['legacy@example.com'], subject: 'Hello', date: '2026-09-01T10:00:00Z',
  folder: 'INBOX', isFromOwner: false, ...o,
});

test('thread key strips reply and forward prefixes', () => {
  assert.equal(threadKeyFor('Re: Lunch Thursday'), 'lunch thursday');
  assert.equal(threadKeyFor('RE: Fwd: Re: Lunch Thursday'), 'lunch thursday');
  assert.equal(threadKeyFor('Lunch  Thursday '), 'lunch thursday');
  assert.equal(threadKeyFor('Re[2]: Lunch Thursday'), 'lunch thursday');
});

test('schema creates and a message round-trips', () => {
  const d = db();
  upsertMessage(d, msg({ bodyText: 'Are you free for lunch?' }));
  const row = d.prepare('SELECT from_addr, subject FROM messages').get() as Record<string, string>;
  assert.equal(row['from_addr'], 'jane@example.com');
  assert.equal(row['subject'], 'Hello');
});

test('upsert is idempotent on (account, message_id, folder)', () => {
  const d = db();
  upsertMessage(d, msg({}));
  upsertMessage(d, msg({ senderClass: 'personal' }));
  const n = d.prepare('SELECT count(*) c FROM messages').get() as { c: number };
  assert.equal(n.c, 1);
  const row = d.prepare('SELECT sender_class FROM messages').get() as { sender_class: string };
  assert.equal(row.sender_class, 'personal');
});

test('the same message in two accounts is two rows but one message_id', () => {
  const d = db();
  upsertMessage(d, msg({ accountId: 'legacy', messageId: '<same@x>' }));
  upsertMessage(d, msg({ accountId: 'primary', messageId: '<same@x>', origin: 'via:legacy' }));
  const rows = d.prepare('SELECT count(*) c FROM messages WHERE message_id = ?').get('<same@x>') as { c: number };
  assert.equal(rows.c, 2);
  const distinct = d.prepare('SELECT count(DISTINCT message_id) c FROM messages').get() as { c: number };
  assert.equal(distinct.c, 1);
});

test('FTS5 search finds body and subject text', () => {
  const d = db();
  upsertMessage(d, msg({
    messageId: '<z@x>',
    subject: 'Properties near you',
    fromAddr: 'digest@example.org',
    bodyText: 'New listings in your area',
  }));
  const hits = search(d, 'listings') as { snip: string }[];
  assert.equal(hits.length, 1);
  assert.match(hits[0]!.snip, /\[listings\]/);
});

test('sender history spans accounts and includes owner replies', () => {
  const d = db();
  upsertMessage(d, msg({ accountId: 'legacy', messageId: '<1@x>', date: '2026-01-01T00:00:00Z' }));
  upsertMessage(d, msg({
    accountId: 'primary', messageId: '<2@x>', date: '2026-02-01T00:00:00Z',
    fromAddr: 'alias@example.com', toAddrs: ['jane@example.com'], isFromOwner: true,
  }));
  const h = senderHistory(d, 'jane@example.com') as { date: string }[];
  assert.equal(h.length, 2);
  assert.equal(h[0]!.date, '2026-01-01T00:00:00Z');
});

test('ownerHasRepliedTo tracks owner outbound replies across accounts', () => {
  const d = db();
  assert.equal(ownerHasRepliedTo(d, 'jane@example.com'), false);
  upsertMessage(d, msg({
    messageId: '<r@x>', fromAddr: 'alias@example.com',
    toAddrs: ['jane@example.com'], isFromOwner: true,
  }));
  assert.equal(ownerHasRepliedTo(d, 'jane@example.com'), true);
});

test('actions log is append-only and records no deletes', () => {
  const d = db();
  logAction(d, 'sync', 'legacy', '231 messages');
  logAction(d, 'move', '<a@x>', 'INBOX -> Archive');
  const kinds = (d.prepare('SELECT kind FROM actions').all() as { kind: string }[]).map((r) => r.kind);
  assert.deepEqual(kinds, ['sync', 'move']);
  assert.equal(kinds.filter((k) => k === 'delete').length, 0);
});
