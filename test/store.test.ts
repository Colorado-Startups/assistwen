import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, openSql, logAction } from '../src/store/db.ts';
import { durableSql, type DurableStorage, type SqlValue } from '../src/store/sql.ts';
import { SCHEMA_STATEMENTS, SCHEMA_VERSION, migrateSql } from '../src/store/schema-statements.ts';
import {
  upsertMessage,
  threadKeyFor,
  senderHistory,
  ownerHasRepliedTo,
  search,
  upsertCalendarEvent,
  listCalendarWindow,
  upsertScrollManifest,
  enqueueApproval,
  decideApproval,
  upsertContact,
  listVipContacts,
  getPersonaProfile,
  upsertPersonaProfile,
  listEligibleHandRows,
} from '../src/store/messages.ts';
import type { MessageRow } from '../src/store/messages.ts';

function db() {
  const d = openDb(':memory:');
  d.prepare("INSERT INTO accounts (id,address,kind) VALUES ('primary','alias@example.com','imap')").run();
  d.prepare("INSERT INTO accounts (id,address,kind) VALUES ('legacy','legacy@example.com','imap')").run();
  return d;
}

function mockDurableStorage(): DurableStorage {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  return {
    sql: {
      exec: (query: string, ...bindings: SqlValue[]) => ({
        toArray: () => raw.prepare(query).all(...bindings) as Record<string, SqlValue>[],
      }),
    },
    transactionSync: <T>(fn: () => T): T => {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const res = fn();
        raw.exec('COMMIT');
        return res;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
  };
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

test('portable durableSql and openSql initialize identical tables and support calendar, scrolls, game, and approvals', () => {
  const durable = durableSql(mockDurableStorage());
  migrateSql(durable);
  assert.ok(SCHEMA_STATEMENTS.length >= 20);
  const ver = durable.all<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'")[0]?.value;
  assert.equal(ver, SCHEMA_VERSION);

  const opened = openSql(':memory:');
  const tablesFromNode = opened.sql
    .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'messages_fts%' ORDER BY name")
    .map((r) => r.name);
  const tablesFromDurable = durable
    .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'messages_fts%' ORDER BY name")
    .map((r) => r.name);
  assert.deepEqual(tablesFromDurable, tablesFromNode);
  for (const required of ['calendar_events', 'calendar_proposals', 'scroll_manifests', 'game_profile', 'game_events', 'approval_queue', 'contacts', 'persona_profile']) {
    assert.ok(tablesFromDurable.includes(required), `missing table ${required}`);
  }

  durable.run("INSERT INTO accounts (id, address, kind) VALUES ('gcal', 'owner@example.com', 'google')");
  upsertCalendarEvent(durable, {
    accountId: 'gcal',
    provider: 'google',
    eventUid: 'ev-1',
    title: 'Design Sync',
    startAt: '2026-12-10T16:00:00Z',
    endAt: '2026-12-10T16:30:00Z',
    tz: 'America/Denver',
    attendees: ['alex@example.org'],
  });
  const win = listCalendarWindow(durable, '2026-12-10T15:00:00Z', '2026-12-10T18:00:00Z');
  assert.equal(win.length, 1);
  assert.equal(win[0]?.['title'], 'Design Sync');

  upsertScrollManifest(durable, {
    accountId: 'gcal',
    provider: 'google',
    fileId: 'drive-42',
    name: 'Q4-Roadmap.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 420_000,
    modifiedAt: '2026-12-10T14:00:00Z',
    sharedExternal: false,
  });
  const scrolls = durable.all<{ name: string }>('SELECT name FROM scroll_manifests WHERE file_id = ?', 'drive-42');
  assert.equal(scrolls[0]?.name, 'Q4-Roadmap.pdf');

  durable.run(
    "INSERT INTO game_profile (id, clarity_xp, rank_key, streak_days, accuracy_shield, charms_json, culls_count, updated_at) VALUES (1, 150, 'dawnlight', 3, 1, '[]', 2, ?)",
    '2026-12-10T15:00:00Z',
  );
  durable.run(
    "INSERT INTO game_events (at, kind, combo_mult, clarity_delta, target_ref) VALUES (?, 'triage', 1.5, 45, '<m1@example.com>')",
    '2026-12-10T15:01:00Z',
  );
  assert.equal(durable.all<{ clarity_xp: number }>('SELECT clarity_xp FROM game_profile WHERE id = 1')[0]?.clarity_xp, 150);

  enqueueApproval(durable, {
    id: 'wax-1',
    kind: 'reply',
    title: 'Reply to Alex',
    payloadText: 'See attached Q4 roadmap.',
    digestSha256: 'abc123digest',
    recallUntil: '2026-12-10T15:05:10Z',
  });
  // Direct skip from pending -> released must fail
  assert.equal(decideApproval(durable, 'wax-1', 'abc123digest', 'released'), false);
  // Wrong digest must fail
  assert.equal(decideApproval(durable, 'wax-1', 'wrong-digest', 'sealed'), false);
  assert.equal(decideApproval(durable, 'wax-1', 'abc123digest', 'sealed'), true);
  assert.equal(durable.all<{ state: string }>("SELECT state FROM approval_queue WHERE id = 'wax-1'")[0]?.state, 'sealed');

  // Re-enqueue cannot mutate an already sealed approval item
  enqueueApproval(durable, {
    id: 'wax-1',
    kind: 'calendar',
    title: 'Tampered',
    payloadText: 'Malicious payload',
    digestSha256: 'evil-digest',
  });
  const sealedRow = durable.all<{ title: string; digest_sha256: string; kind: string }>(
    "SELECT title, digest_sha256, kind FROM approval_queue WHERE id = 'wax-1'",
  )[0]!;
  assert.equal(sealedRow.title, 'Reply to Alex');
  assert.equal(sealedRow.digest_sha256, 'abc123digest');
  assert.equal(sealedRow.kind, 'reply');

  // Terminal states (recalled / cancelled / released) cannot re-transition
  assert.equal(decideApproval(durable, 'wax-1', 'abc123digest', 'recalled'), true);
  assert.equal(decideApproval(durable, 'wax-1', 'abc123digest', 'released'), false);
  assert.equal(decideApproval(durable, 'wax-1', 'abc123digest', 'sealed'), false);

  enqueueApproval(durable, {
    id: 'wax-2',
    kind: 'scroll',
    title: 'Cancel test',
    payloadText: 'Clean text',
    digestSha256: 'wax2digest',
  });
  assert.equal(decideApproval(durable, 'wax-2', 'wax2digest', 'cancelled'), true);
  assert.equal(decideApproval(durable, 'wax-2', 'wax2digest', 'released'), false);
  opened.close();
});

test('nested nodeSql transactions roll back inner savepoints cleanly', () => {
  const opened = openSql(':memory:');
  opened.sql.run("INSERT INTO accounts (id, address, kind) VALUES ('acc', 'owner@example.com', 'imap')");
  opened.sql.transaction(() => {
    opened.sql.run(
      "INSERT INTO game_events (at, kind, combo_mult, clarity_delta, target_ref) VALUES ('2026-12-10T10:00:00Z', 'triage', 1.0, 20, 'outer')",
    );
    assert.throws(() => {
      opened.sql.transaction(() => {
        opened.sql.run(
          "INSERT INTO game_events (at, kind, combo_mult, clarity_delta, target_ref) VALUES ('2026-12-10T10:00:01Z', 'triage', 1.0, 99, 'inner')",
        );
        throw new Error('boom');
      });
    });
  });
  const refs = opened.sql.all<{ target_ref: string }>('SELECT target_ref FROM game_events').map((r) => r.target_ref);
  assert.deepEqual(refs, ['outer']);
  opened.close();
});

test('indexed query on 200 synthetic messages completes under 5ms', () => {
  const d = db();
  d.exec('BEGIN IMMEDIATE');
  for (let i = 0; i < 200; i += 1) {
    upsertMessage(d, msg({
      messageId: `<perf-${i}@example.com>`,
      threadKey: `topic-${i % 20}`,
      subject: `Status Update ${i}`,
      bodyText: `Message body ${i} regarding quarterly planning.`,
      senderClass: i % 5 === 0 ? 'personal' : 'notification',
      date: `2026-12-01T${String(i % 24).padStart(2, '0')}:00:00Z`,
    }));
  }
  d.exec('COMMIT');
  const start = performance.now();
  const rows = d.prepare('SELECT id, message_id FROM messages WHERE sender_class = ? ORDER BY date DESC LIMIT 20').all('personal');
  const elapsedMs = performance.now() - start;
  assert.equal(rows.length, 20);
  assert.ok(elapsedMs < 5, `expected indexed query < 5ms, got ${elapsedMs.toFixed(2)}ms`);
  d.close();
});

test('schema v3 contacts and persona_profile round-trip cleanly via portable Sql', () => {
  const opened = openSql(':memory:');
  const ver = opened.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'")[0]?.value;
  assert.equal(ver, '3');

  upsertContact(opened.sql, {
    email: 'Board@Example.com',
    name: 'Board Chair',
    orgDomain: 'example.com',
    vipTier: 2,
    responseSlaHours: 4,
    threadCount: 12,
    lastContactAt: '2026-12-11T12:00:00Z',
    provider: 'google',
    notes: 'Priority quarterly review',
  });
  upsertContact(opened.sql, {
    email: 'newsletter@example.org',
    orgDomain: 'example.org',
    vipTier: 0,
    threadCount: 30,
  });
  upsertContact(opened.sql, {
    email: 'partner@example.net',
    name: 'Key Partner',
    orgDomain: 'example.net',
    vipTier: 1,
    threadCount: 5,
    provider: 'icloud',
  });

  const vips = listVipContacts(opened.sql, 1);
  assert.equal(vips.length, 2);
  assert.equal(vips[0]?.email, 'board@example.com');
  assert.equal(vips[0]?.vipTier, 2);
  assert.equal(vips[0]?.responseSlaHours, 4);
  assert.equal(vips[1]?.email, 'partner@example.net');

  assert.equal(getPersonaProfile(opened.sql), null);
  upsertPersonaProfile(opened.sql, {
    initiativesMd: '- Launch Q4 Spire\n- Protect focus blocks',
    styleMd: 'Warm, direct, under 3 sentences.',
    standingReplies: { intro: 'Happy to connect next Tuesday.' },
    styleAttunementPct: 86,
    activeJokers: ['dawn_shield', 'voice_mirror'],
    restDays: ['2026-12-13'],
    updatedAt: '2026-12-11T15:00:00Z',
  });
  upsertPersonaProfile(opened.sql, {
    styleAttunementPct: 91,
    updatedAt: '2026-12-11T16:00:00Z',
  });

  const profile = getPersonaProfile(opened.sql);
  assert.ok(profile !== null);
  assert.equal(profile.id, 1);
  assert.equal(profile.styleAttunementPct, 91);
  assert.equal(profile.styleMd, 'Warm, direct, under 3 sentences.');
  assert.deepEqual(profile.activeJokers, ['dawn_shield', 'voice_mirror']);
  assert.deepEqual(profile.restDays, ['2026-12-13']);
  assert.deepEqual(profile.standingReplies, { intro: 'Happy to connect next Tuesday.' });
  opened.close();
});

test('ownerHasRepliedTo and senderHistory match exact normalized addresses and reject lookalikes and LIKE wildcards (#108)', () => {
  const d = db();
  upsertMessage(d, msg({
    messageId: '<bob-real@x>',
    fromAddr: 'owner@example.com',
    toAddrs: ['  Bob@Example.com  ', 'other@example.org'],
    isFromOwner: true,
    date: '2026-03-01T00:00:00Z',
  }));
  upsertMessage(d, msg({
    messageId: '<lookalike-1@x>',
    fromAddr: 'owner@example.com',
    toAddrs: ['evilbob@example.com'],
    isFromOwner: true,
    date: '2026-03-02T00:00:00Z',
  }));
  upsertMessage(d, msg({
    messageId: '<lookalike-2@x>',
    fromAddr: 'owner@example.com',
    toAddrs: ['bob@example.com.attacker.example'],
    isFromOwner: true,
    date: '2026-03-03T00:00:00Z',
  }));
  // Malformed non-JSON to_addrs row must not throw or falsely match.
  d.prepare(
    `INSERT INTO messages (account_id, message_id, thread_key, from_addr, to_addrs, subject, date, folder, is_from_owner)
     VALUES ('legacy', '<bad-json@x>', 't', 'owner@example.com', 'not-valid-json bob@example.com', 's', '2026-03-04T00:00:00Z', 'Sent', 1)`,
  ).run();

  assert.equal(ownerHasRepliedTo(d, 'bob@example.com'), true);
  assert.equal(ownerHasRepliedTo(d, ' BOB@EXAMPLE.COM '), true);
  assert.equal(ownerHasRepliedTo(d, 'bob@example.org'), false);
  assert.equal(ownerHasRepliedTo(d, 'attacker@example.com'), false);
  assert.equal(ownerHasRepliedTo(d, '%'), false);
  assert.equal(ownerHasRepliedTo(d, '_'), false);
  assert.equal(ownerHasRepliedTo(d, 'bob%@example.com'), false);
  assert.equal(ownerHasRepliedTo(d, 'b_b@example.com'), false);
  assert.equal(ownerHasRepliedTo(d, '   '), false);

  const bobHist = senderHistory(d, 'bob@example.com') as { message_id: string }[];
  assert.deepEqual(bobHist.map((r) => r.message_id), ['<bob-real@x>']);
  assert.deepEqual(senderHistory(d, '%'), []);
  assert.deepEqual(senderHistory(d, 'b_b@example.com'), []);
  assert.deepEqual(senderHistory(d, '  '), []);

  // Direct check for listEligibleHandRows finite limit hardening.
  const opened = openSql(':memory:');
  opened.db.prepare("INSERT INTO accounts (id, address, kind) VALUES ('legacy', 'owner@example.com', 'imap')").run();
  upsertMessage(opened.db, msg({ messageId: '<hand-1@x>', fromAddr: 'alice@example.org', isFromOwner: false }));
  const nanHand = listEligibleHandRows(opened.sql, { limit: Number.NaN });
  assert.equal(nanHand.length, 1);
  opened.close();
});

test('openDb opens an initialized WAL database for reads during an active BEGIN IMMEDIATE writer (#69)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistwen-sqlite-lock-'));
  const dbPath = join(dir, 'mail.db');
  let connA: DatabaseSync | undefined;
  let connB: DatabaseSync | undefined;
  try {
    connA = openDb(dbPath);
    connA.prepare("INSERT INTO accounts (id, address, kind) VALUES ('primary', 'owner@example.com', 'imap')").run();
    upsertMessage(connA, msg({
      accountId: 'primary',
      messageId: '<committed@example.org>',
      subject: 'Committed Sync Message',
      bodyText: 'Visible while writer holds lock.',
    }));
    assert.equal(statSync(dbPath).mode & 0o777, 0o600);

    connA.exec('BEGIN IMMEDIATE');
    upsertMessage(connA, msg({
      accountId: 'primary',
      messageId: '<uncommitted@example.org>',
      subject: 'Uncommitted Sync Message',
      bodyText: 'Not yet visible to reader.',
    }));

    connB = openDb(dbPath);
    const fk = connB.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    assert.equal(fk.foreign_keys, 1);

    const beforeCommit = connB.prepare('SELECT message_id FROM messages ORDER BY message_id').all() as { message_id: string }[];
    assert.deepEqual(beforeCommit.map((r) => r.message_id), ['<committed@example.org>']);

    const hits = search(connB, 'Visible') as { snip: string }[];
    assert.equal(hits.length, 1);

    connA.exec('COMMIT');
    const afterCommit = connB.prepare('SELECT message_id FROM messages ORDER BY message_id').all() as { message_id: string }[];
    assert.deepEqual(afterCommit.map((r) => r.message_id), ['<committed@example.org>', '<uncommitted@example.org>']);
  } finally {
    connB?.close();
    connA?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('openDb upgrades an older schema_version database and initializes fresh on-disk databases (#69)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistwen-sqlite-upgrade-'));
  const dbPath = join(dir, 'mail.db');
  let db1: DatabaseSync | undefined;
  let db2: DatabaseSync | undefined;
  try {
    db1 = openDb(dbPath);
    db1.prepare("UPDATE meta SET value = '2' WHERE key = 'schema_version'").run();
    db1.exec('DROP TABLE persona_profile');
    db1.close();
    db1 = undefined;

    db2 = openDb(dbPath);
    const ver = db2.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string };
    assert.equal(ver.value, SCHEMA_VERSION);
    db2.prepare(
      "INSERT INTO persona_profile (id, initiatives_md, style_md, standing_replies_json, style_attunement_pct, active_jokers_json, rest_days_json, updated_at) VALUES (1, '', '', '{}', 80, '[\"dawn_shield\"]', '[]', '2026-12-30T16:00:00Z')",
    ).run();
    const row = db2.prepare('SELECT style_attunement_pct FROM persona_profile WHERE id = 1').get() as { style_attunement_pct: number };
    assert.equal(row.style_attunement_pct, 80);
  } finally {
    db2?.close();
    db1?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
