#!/usr/bin/env node
import { openDb } from '../src/store/db.ts';
import { loadIdentityConfig } from '../src/identity.ts';
import { syncImapAccount } from '../src/sync/imap.ts';

const args = new Set(process.argv.slice(2));
const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] ?? 500);
const onlyId = process.argv.find((a) => a.startsWith('--account='))?.split('=')[1];

const identity = loadIdentityConfig();
const accounts = onlyId
  ? identity.imapAccounts.filter((a) => a.id === onlyId)
  : identity.imapAccounts;

if (accounts.length === 0) {
  console.error('No matching IMAP accounts configured in ~/.mailadriel/config.json (or MAILADRIEL_CONFIG).');
  process.exit(1);
}
void args;

const db = openDb();
let failures = 0;
for (const acct of accounts) {
  process.stdout.write(`\n${acct.id} (login: ${acct.login})\n`);
  try {
    const n = await syncImapAccount(db, acct, identity, {
      limit,
      onProgress: (mailbox, done) => process.stdout.write(`  ${mailbox}: ${done}\r`),
    });
    process.stdout.write(`  done: ${n} messages indexed\n`);
  } catch (e) {
    failures++;
    process.stdout.write(`  FAILED: ${(e as Error).message}\n`);
  }
}

const counts = db.prepare(
  'SELECT account_id, count(*) AS n FROM messages GROUP BY account_id').all();
console.log('\nStore:', counts.length ? counts : '(empty)');
const cls = db.prepare(
  'SELECT sender_class, count(*) AS n FROM messages GROUP BY sender_class ORDER BY n DESC').all();
if (cls.length) console.log('By class:', cls);

process.exit(failures ? 1 : 0);
