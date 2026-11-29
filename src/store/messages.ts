import type { DB } from './db.ts';
import type { SenderClass } from '../classify/types.ts';

export interface MessageRow {
  accountId: string;
  messageId: string;
  threadKey: string;
  inReplyTo?: string;
  referencesList?: string;
  fromAddr: string;
  fromName?: string;
  toAddrs: string[];
  ccAddrs?: string[];
  subject: string;
  date: string;
  folder: string;
  flags?: string[];
  isFromOwner: boolean;
  bodyText?: string;
  attachmentNames?: string[];
  senderClass?: SenderClass;
  origin?: string;
  listUnsubscribe?: string;
  listUnsubscribePost?: string;
  listId?: string;
  authResults?: string;
}

/** Normalised thread key: subject stripped of reply/forward prefixes. */
export function threadKeyFor(subject: string): string {
  return subject
    .replace(/^(\s*(re|fwd?|aw|sv|vs|antw)\s*(\[\d+\])?\s*:\s*)+/i, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function upsertMessage(db: DB, m: MessageRow): void {
  db.prepare(`
    INSERT INTO messages (
      account_id, message_id, thread_key, in_reply_to, references_list,
      from_addr, from_name, to_addrs, cc_addrs, subject, date, folder, flags,
      is_from_owner, body_text, attachment_names, sender_class, origin,
      list_unsubscribe, list_unsubscribe_post, list_id, auth_results
    ) VALUES (
      @accountId, @messageId, @threadKey, @inReplyTo, @referencesList,
      @fromAddr, @fromName, @toAddrs, @ccAddrs, @subject, @date, @folder, @flags,
      @isFromOwner, @bodyText, @attachmentNames, @senderClass, @origin,
      @listUnsubscribe, @listUnsubscribePost, @listId, @authResults
    )
    ON CONFLICT (account_id, message_id, folder) DO UPDATE SET
      flags = excluded.flags,
      sender_class = excluded.sender_class,
      body_text = COALESCE(excluded.body_text, messages.body_text)
  `).run({
    accountId: m.accountId, messageId: m.messageId, threadKey: m.threadKey,
    inReplyTo: m.inReplyTo ?? null, referencesList: m.referencesList ?? null,
    fromAddr: m.fromAddr, fromName: m.fromName ?? null,
    toAddrs: JSON.stringify(m.toAddrs), ccAddrs: JSON.stringify(m.ccAddrs ?? []),
    subject: m.subject, date: m.date, folder: m.folder,
    flags: JSON.stringify(m.flags ?? []), isFromOwner: m.isFromOwner ? 1 : 0,
    bodyText: m.bodyText ?? null,
    attachmentNames: JSON.stringify(m.attachmentNames ?? []),
    senderClass: m.senderClass ?? null, origin: m.origin ?? null,
    listUnsubscribe: m.listUnsubscribe ?? null,
    listUnsubscribePost: m.listUnsubscribePost ?? null,
    listId: m.listId ?? null, authResults: m.authResults ?? null,
  });
}

/** Everything to or from an address across every indexed account, oldest first. */
export function senderHistory(db: DB, addr: string, limit = 200): unknown[] {
  return db.prepare(`
    SELECT DISTINCT message_id, account_id, from_addr, subject, date, folder,
           is_from_owner, sender_class, substr(body_text, 1, 2000) AS excerpt
    FROM messages
    WHERE lower(from_addr) = lower(?)
       OR lower(to_addrs) LIKE lower(?)
    ORDER BY date ASC
    LIMIT ?
  `).all(addr, `%${addr}%`, limit);
}

/** True when the owner has previously sent mail to this address from any account. */
export function ownerHasRepliedTo(db: DB, addr: string): boolean {
  const row = db.prepare(`
    SELECT 1 FROM messages
    WHERE is_from_owner = 1 AND lower(to_addrs) LIKE lower(?) LIMIT 1
  `).get(`%${addr}%`);
  return row !== undefined;
}

export function search(db: DB, query: string, limit = 50): unknown[] {
  return db.prepare(`
    SELECT m.message_id, m.account_id, m.from_addr, m.subject, m.date, m.folder,
           m.sender_class, snippet(messages_fts, 1, '[', ']', '…', 20) AS snip
    FROM messages_fts f JOIN messages m ON m.id = f.rowid
    WHERE messages_fts MATCH ?
    ORDER BY rank LIMIT ?
  `).all(query, limit);
}
