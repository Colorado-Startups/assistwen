#!/usr/bin/env node
import { openDb } from '../src/store/db.ts';
import { loadIdentityConfig } from '../src/identity.ts';
import { syncImapAccount } from '../src/sync/imap.ts';
import { keychainPassword } from '../src/sync/keychain.ts';
import {
  fetchAppleCalDavEventsToMemory,
  parseSyncCliArgs,
  runCloudflareOnlySync,
} from '../src/sync/edge-push.ts';

const opts = parseSyncCliArgs(process.argv.slice(2));
const identity = loadIdentityConfig();
const accounts = opts.accountId
  ? identity.imapAccounts.filter((a) => a.id === opts.accountId)
  : identity.imapAccounts;

if (accounts.length === 0) {
  console.error('No matching IMAP accounts configured in ~/.assistwen/config.json (or ASSISTWEN_CONFIG).');
  process.exit(1);
}

if (opts.mode === 'cloudflare-only') {
  const workerUrl = (opts.workerUrl ?? process.env['ASSISTWEN_WORKER_URL'] ?? '').trim();
  if (!workerUrl) {
    console.error('Missing --worker-url (or ASSISTWEN_WORKER_URL) for --mode cloudflare-only.');
    process.exit(1);
  }
  const hmacSecret = (
    process.env['ASSISTWEN_LINK_HMAC_SECRET'] ??
    (await keychainPassword('assistwen-link', 'hmac').catch(() => ''))
  ).trim();
  if (!hmacSecret) {
    console.error('Missing HMAC secret (set ASSISTWEN_LINK_HMAC_SECRET or Keychain service assistwen-link).');
    process.exit(1);
  }

  const calDavUrl = process.env['ASSISTWEN_CALDAV_URL']?.trim();
  const summary = await runCloudflareOnlySync({
    accounts,
    identity,
    workerUrl,
    hmacSecret,
    limit: opts.limit,
    readCalendarEvents: calDavUrl
      ? async (acct) => {
          const appPassword = await keychainPassword(acct.keychainService, acct.login);
          const nowIso = new Date().toISOString();
          const weekAheadIso = new Date(Date.now() + 7 * 86_400_000).toISOString();
          return fetchAppleCalDavEventsToMemory({
            calDavUrl,
            appleId: acct.login,
            appPassword,
            startIso: nowIso,
            endIso: weekAheadIso,
          });
        }
      : undefined,
    onAccountDone: (acct, res) => {
      process.stdout.write(
        `${acct.id} -> cloudflare-only: ${res.syncedMessages} messages, ${res.syncedEvents} events pushed (0 B local cache)\n`,
      );
    },
    onAccountError: (acct, err) => {
      process.stdout.write(`${acct.id} FAILED: ${err.message}\n`);
    },
  });

  console.log(
    `\nCloudflare-only RAM sync: ${summary.accountsSynced} account(s), ${summary.pushedMessages} messages, ${summary.pushedEvents} events, ${summary.pushedContacts} contacts (0 B local cache).`,
  );
  process.exit(summary.failures ? 1 : 0);
}

const db = openDb();
let failures = 0;
for (const acct of accounts) {
  process.stdout.write(`\n${acct.id} (login: ${acct.login})\n`);
  try {
    const n = await syncImapAccount(db, acct, identity, {
      limit: opts.limit,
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
