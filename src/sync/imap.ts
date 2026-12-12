// SPDX-License-Identifier: Apache-2.0
// Bounded IMAP mailbox sync into local SQLite using read-only macOS Keychain credentials.

import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import type { DB } from '../store/db.ts';
import { logAction } from '../store/db.ts';
import { upsertMessage, threadKeyFor, ownerHasRepliedTo } from '../store/messages.ts';
import { parseHeaders, addressOf, earliestAuthResults } from '../classify/headers.ts';
import { classifySender, applyBehaviouralSignal } from '../classify/sender.ts';
import { detectOrigin } from '../classify/origin.ts';
import { keychainPassword } from './keychain.ts';
import { isOwnAddress, type IdentityConfig, type ImapAccount } from '../identity.ts';

interface SyncOptions {
  /** Cap per mailbox for bounded initial sync. */
  limit?: number;
  onProgress?: (mailbox: string, done: number) => void;
}

export async function syncImapAccount(
  db: DB,
  acct: ImapAccount,
  identity: IdentityConfig,
  opts: SyncOptions = {},
): Promise<number> {
  const password = await keychainPassword(acct.keychainService, acct.login);
  const client = new ImapFlow({
    host: acct.host, port: 993, secure: true,
    auth: { user: acct.login, pass: password },
    logger: false,
  });

  let total = 0;
  await client.connect();
  try {
    db.prepare(`INSERT INTO accounts (id, address, kind) VALUES (?, ?, 'imap')
                ON CONFLICT (id) DO UPDATE SET address = excluded.address`)
      .run(acct.id, acct.login);

    for (const mailbox of acct.mailboxes) {
      let lock;
      try { lock = await client.getMailboxLock(mailbox); }
      catch { continue; }
      try {
        const count = typeof client.mailbox === 'object' ? client.mailbox.exists : 0;
        if (!count) continue;
        const limit = opts.limit ?? 500;
        const from = Math.max(1, count - limit + 1);

        for await (const msg of client.fetch(`${from}:*`, {
          uid: true, envelope: true, flags: true, headers: true, source: true,
        })) {
          const raw = msg.headers?.toString() ?? '';
          const h = parseHeaders(raw);
          const messageId = (h['message-id'] ?? `<uid-${msg.uid}@${acct.id}>`).trim();
          const fromAddr = addressOf(h['from']);
          const subject = msg.envelope?.subject ?? h['subject'] ?? '';
          const isFromOwner = isOwnAddress(fromAddr, identity);

          let bodyText: string | undefined;
          let attachmentNames: string[] = [];
          if (msg.source) {
            const parsed = await simpleParser(msg.source, { skipHtmlToText: false });
            bodyText = (parsed.text ?? '').slice(0, 200_000);
            attachmentNames = (parsed.attachments ?? [])
              .map((a) => a.filename ?? 'unnamed').slice(0, 50);
          }

          let cls = classifySender({
            headers: h, subject, fromAddr, ownAddresses: identity.ownAddresses,
          });
          if (!isFromOwner) {
            cls = applyBehaviouralSignal(cls, ownerHasRepliedTo(db, fromAddr));
          }

          upsertMessage(db, {
            accountId: acct.id, messageId, threadKey: threadKeyFor(subject),
            inReplyTo: h['in-reply-to'], referencesList: h['references'],
            fromAddr, fromName: msg.envelope?.from?.[0]?.name,
            toAddrs: (msg.envelope?.to ?? []).map((a) => a.address ?? '').filter(Boolean),
            ccAddrs: (msg.envelope?.cc ?? []).map((a) => a.address ?? '').filter(Boolean),
            subject, date: (msg.envelope?.date instanceof Date ? msg.envelope.date : new Date()).toISOString(),
            folder: mailbox, flags: [...(msg.flags ?? [])], isFromOwner,
            bodyText, attachmentNames, senderClass: cls,
            origin: detectOrigin(h, acct.id),
            listUnsubscribe: h['list-unsubscribe'],
            listUnsubscribePost: h['list-unsubscribe-post'],
            listId: h['list-id'],
            authResults: earliestAuthResults(h),
          });
          total++;
          if (total % 50 === 0) opts.onProgress?.(mailbox, total);
        }
      } finally { lock.release(); }
    }
    logAction(db, 'sync', acct.id, `${total} messages`);
  } finally {
    await client.logout().catch(() => client.close());
  }
  return total;
}
