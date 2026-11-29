import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/store/db.ts';
import { upsertMessage } from '../src/store/messages.ts';
import type { MessageRow } from '../src/store/messages.ts';

const QUEUE = `
  SELECT m.id, m.message_id, m.subject
  FROM messages m
  WHERE m.sender_class = 'personal'
    AND m.is_from_owner = 0
    AND m.folder NOT IN ('Archive', 'Records')
    AND m.date = (SELECT max(m2.date) FROM messages m2 WHERE m2.thread_key = m.thread_key)
    AND NOT EXISTS (
      SELECT 1 FROM messages s
      WHERE s.thread_key = m.thread_key AND s.is_from_owner = 1 AND s.date > m.date)
    AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.message_id = m.id)
  ORDER BY m.date DESC`;

function db() {
  const d = openDb(':memory:');
  d.prepare("INSERT INTO accounts (id,address,kind) VALUES ('primary','alias@example.com','imap')").run();
  return d;
}

const m = (o: Partial<MessageRow>): MessageRow => ({
  accountId: 'primary', messageId: '<x@x>', threadKey: 't', fromAddr: 'jane@example.com',
  toAddrs: ['alias@example.com'], subject: 'S', date: '2026-09-01T00:00:00Z',
  folder: 'INBOX', isFromOwner: false, senderClass: 'personal', ...o,
});

const queue = (d: ReturnType<typeof db>) => (d.prepare(QUEUE).all() as { message_id: string }[]).map((r) => r.message_id);

test('an unanswered personal message is queued', () => {
  const d = db();
  upsertMessage(d, m({ messageId: '<a@x>' }));
  assert.deepEqual(queue(d), ['<a@x>']);
});

test('non-personal mail never enters the queue', () => {
  const d = db();
  upsertMessage(d, m({ messageId: '<mk@x>', senderClass: 'marketing' }));
  upsertMessage(d, m({ messageId: '<nt@x>', threadKey: 't2', senderClass: 'notification' }));
  assert.deepEqual(queue(d), []);
});

test('a thread the owner already answered is not re-surfaced', () => {
  const d = db();
  upsertMessage(d, m({ messageId: '<in@x>', date: '2026-09-01T00:00:00Z' }));
  assert.deepEqual(queue(d), ['<in@x>']);
  upsertMessage(d, m({
    messageId: '<out@x>', date: '2026-09-02T00:00:00Z',
    fromAddr: 'alias@example.com', toAddrs: ['jane@example.com'],
    isFromOwner: true, folder: 'Sent',
  }));
  assert.deepEqual(queue(d), []);
});

test('a reply sent BEFORE the new incoming message does not suppress it', () => {
  const d = db();
  upsertMessage(d, m({
    messageId: '<old-out@x>', date: '2026-08-01T00:00:00Z',
    fromAddr: 'alias@example.com', isFromOwner: true, folder: 'Sent',
  }));
  upsertMessage(d, m({ messageId: '<new-in@x>', date: '2026-09-01T00:00:00Z' }));
  assert.deepEqual(queue(d), ['<new-in@x>']);
});

test('only the latest message in a thread is queued', () => {
  const d = db();
  upsertMessage(d, m({ messageId: '<1@x>', date: '2026-09-01T00:00:00Z' }));
  upsertMessage(d, m({ messageId: '<2@x>', date: '2026-09-02T00:00:00Z' }));
  assert.deepEqual(queue(d), ['<2@x>']);
});

test('filed mail is out of the queue', () => {
  const d = db();
  upsertMessage(d, m({ messageId: '<ar@x>', folder: 'Archive' }));
  upsertMessage(d, m({ messageId: '<rc@x>', threadKey: 't2', folder: 'Records' }));
  assert.deepEqual(queue(d), []);
});

test('a message with a saved draft is not re-queued', () => {
  const d = db();
  upsertMessage(d, m({ messageId: '<a@x>' }));
  const row = d.prepare('SELECT id FROM messages').get() as { id: number };
  d.prepare(`INSERT INTO drafts (message_id, coach, move, reasoning, body, created_at)
             VALUES (?, 'email_responder', 'yes', 'aligned', 'Sure.', '2026-09-19T00:00:00Z')`).run(row.id);
  assert.deepEqual(queue(d), []);
});
