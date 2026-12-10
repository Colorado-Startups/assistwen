import type { DB } from './db.ts';
import type { Sql } from './sql.ts';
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

export interface CalendarEventRow {
  accountId: string;
  provider: 'google' | 'microsoft' | 'icloud';
  eventUid: string;
  title: string;
  startAt: string;
  endAt: string;
  tz?: string;
  busyStatus?: string;
  attendees?: string[];
  updatedAt?: string;
}

export interface ScrollManifestRow {
  accountId: string;
  provider: 'google' | 'onedrive' | 'icloud' | 'local';
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  modifiedAt: string;
  webUrl?: string;
  sharedExternal?: boolean;
}

export interface ApprovalItemRow {
  id: string;
  kind: 'reply' | 'calendar' | 'unsubscribe' | 'scroll';
  title: string;
  payloadText: string;
  digestSha256: string;
  recallUntil?: string | null;
  createdAt?: string;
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
           m.sender_class, snippet(messages_fts, 1, '[', ']', '...', 20) AS snip
    FROM messages_fts f JOIN messages m ON m.id = f.rowid
    WHERE messages_fts MATCH ?
    ORDER BY rank LIMIT ?
  `).all(query, limit);
}

/** Upserts a normalized calendar event into portable `Sql` storage. */
export function upsertCalendarEvent(sql: Sql, ev: CalendarEventRow): void {
  sql.run(
    `INSERT INTO calendar_events (
      account_id, provider, event_uid, title, start_at, end_at, tz, busy_status, attendees_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (account_id, event_uid) DO UPDATE SET
      title = excluded.title,
      start_at = excluded.start_at,
      end_at = excluded.end_at,
      tz = excluded.tz,
      busy_status = excluded.busy_status,
      attendees_json = excluded.attendees_json,
      updated_at = excluded.updated_at`,
    ev.accountId,
    ev.provider,
    ev.eventUid,
    ev.title,
    ev.startAt,
    ev.endAt,
    ev.tz ?? 'UTC',
    ev.busyStatus ?? 'busy',
    JSON.stringify(ev.attendees ?? []),
    ev.updatedAt ?? new Date().toISOString(),
  );
}

/** Returns calendar events overlapping `[startIso, endIso]`, oldest first. */
export function listCalendarWindow(sql: Sql, startIso: string, endIso: string): Record<string, string | number | null>[] {
  return sql.all(
    `SELECT account_id, provider, event_uid, title, start_at, end_at, tz, busy_status, attendees_json
     FROM calendar_events
     WHERE end_at > ? AND start_at < ?
     ORDER BY start_at ASC`,
    startIso,
    endIso,
  );
}

/** Upserts a drive scroll metadata manifest (zero file bytes stored). */
export function upsertScrollManifest(sql: Sql, doc: ScrollManifestRow): void {
  sql.run(
    `INSERT INTO scroll_manifests (
      account_id, provider, file_id, name, mime_type, size_bytes, modified_at, web_url, shared_external
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (account_id, file_id) DO UPDATE SET
      name = excluded.name,
      mime_type = excluded.mime_type,
      size_bytes = excluded.size_bytes,
      modified_at = excluded.modified_at,
      web_url = excluded.web_url,
      shared_external = excluded.shared_external`,
    doc.accountId,
    doc.provider,
    doc.fileId,
    doc.name,
    doc.mimeType,
    doc.sizeBytes,
    doc.modifiedAt,
    doc.webUrl ?? null,
    doc.sharedExternal ? 1 : 0,
  );
}

const ALLOWED_APPROVAL_FROM: Readonly<Record<'sealed' | 'recalled' | 'released' | 'cancelled', readonly string[]>> = {
  sealed: ['pending'],
  recalled: ['sealed'],
  released: ['sealed'],
  cancelled: ['pending', 'sealed'],
};

/** Queues a digest-pinned plain-text approval item in `approval_queue` while still pending. */
export function enqueueApproval(sql: Sql, item: ApprovalItemRow): void {
  const now = item.createdAt ?? new Date().toISOString();
  sql.run(
    `INSERT INTO approval_queue (id, kind, title, payload_text, digest_sha256, state, recall_until, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       kind = excluded.kind,
       title = excluded.title,
       payload_text = excluded.payload_text,
       digest_sha256 = excluded.digest_sha256,
       recall_until = excluded.recall_until
     WHERE approval_queue.state = 'pending'`,
    item.id,
    item.kind,
    item.title,
    item.payloadText,
    item.digestSha256,
    item.recallUntil ?? null,
    now,
  );
}

/** Atomically transitions a queued approval item only from an allowed state when its pinned SHA-256 digest matches. */
export function decideApproval(
  sql: Sql,
  id: string,
  digestSha256: string,
  state: 'sealed' | 'recalled' | 'released' | 'cancelled',
): boolean {
  const allowed = ALLOWED_APPROVAL_FROM[state];
  return sql.transaction(() => {
    const rows = sql.all<{ digest_sha256: string; state: string }>(
      'SELECT digest_sha256, state FROM approval_queue WHERE id = ?',
      id,
    );
    const current = rows[0];
    if (!current || current.digest_sha256 !== digestSha256 || !allowed.includes(current.state)) {
      return false;
    }
    const placeholders = allowed.map(() => '?').join(', ');
    sql.run(
      `UPDATE approval_queue
       SET state = ?, decided_at = ?
       WHERE id = ? AND digest_sha256 = ? AND state IN (${placeholders})`,
      state,
      new Date().toISOString(),
      id,
      digestSha256,
      ...allowed,
    );
    return true;
  });
}
