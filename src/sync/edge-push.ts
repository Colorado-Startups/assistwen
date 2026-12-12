// SPDX-License-Identifier: Apache-2.0
// RAM-only Apple/IMAP + CalDAV feeder that signs and pushes sync batches to Cloudflare AssistwenSpire (/link/sync)
// without opening or writing any local SQLite database on disk (0 B local mail cache).

import { ImapFlow, type FetchMessageObject } from 'imapflow';
import { simpleParser } from 'mailparser';
import { parseHeaders, addressOf } from '../classify/headers.ts';
import { classifySender } from '../classify/sender.ts';
import { isOwnAddress, type IdentityConfig, type ImapAccount } from '../identity.ts';
import {
  assertAppleCalDavHost,
  buildAppleBasicAuthHeader,
  buildCalDavReportXml,
  mapAppleImapEnvelope,
  parseIcsEvents,
} from '../providers/apple.ts';
import { keychainPassword } from './keychain.ts';

export const EDGE_BODY_MAX_CHARS = 16_384;

export interface EdgeSyncMessage {
  readonly messageId: string;
  readonly threadKey?: string;
  readonly fromAddr: string;
  readonly toAddrs: readonly string[];
  readonly subject: string;
  readonly date: string;
  readonly folder: string;
  readonly isFromOwner: boolean;
  readonly bodyText?: string;
  readonly attachmentNames?: readonly string[];
  readonly senderClass?: string;
}

export interface EdgeSyncEvent {
  readonly eventUid: string;
  readonly provider: 'google' | 'microsoft' | 'icloud';
  readonly title: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly tz?: string;
  readonly busyStatus?: string;
}

export interface EdgeSyncContact {
  readonly email: string;
  readonly name?: string | null;
  readonly orgDomain: string;
  readonly vipTier?: number;
  readonly provider?: string;
}

export interface EdgeSyncBatch {
  readonly accountId: string;
  readonly address: string;
  readonly provider: 'icloud' | 'google' | 'microsoft' | 'imap';
  readonly messages: readonly EdgeSyncMessage[];
  readonly events?: readonly EdgeSyncEvent[];
  readonly contacts?: readonly EdgeSyncContact[];
}

export interface EdgePushResult {
  readonly ok: boolean;
  readonly syncedMessages: number;
  readonly syncedEvents: number;
  readonly syncedScrolls: number;
  readonly syncedContacts?: number;
}

export interface SyncCliOptions {
  readonly mode: 'local' | 'cloudflare-only';
  readonly limit: number;
  readonly accountId?: string;
  readonly workerUrl?: string;
}

function readSyncFlagValue(argv: readonly string[], index: number, flag: string): { value: string; nextIndex: number } {
  const arg = argv[index] ?? '';
  if (arg.includes('=')) {
    return { value: arg.slice(flag.length + 1), nextIndex: index };
  }
  return { value: argv[index + 1] ?? '', nextIndex: index + 1 };
}

/** Parses `assistwen-sync` CLI flags cleanly for both local and `--mode cloudflare-only` runs. */
export function parseSyncCliArgs(argv: readonly string[]): SyncCliOptions {
  let mode: 'local' | 'cloudflare-only' = 'local';
  let limit = 500;
  let accountId: string | undefined;
  let workerUrl: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--mode' || arg === '--mode=cloudflare-only' || arg === '--mode=local') {
      const parsed = readSyncFlagValue(argv, i, '--mode');
      i = parsed.nextIndex;
      if (parsed.value !== 'local' && parsed.value !== 'cloudflare-only') {
        throw new Error(`Unsupported --mode: ${parsed.value}`);
      }
      mode = parsed.value;
    } else if (arg === '--limit' || arg.startsWith('--limit=')) {
      const parsed = readSyncFlagValue(argv, i, '--limit');
      i = parsed.nextIndex;
      const n = Number(parsed.value);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid --limit: ${parsed.value}`);
      limit = Math.trunc(n);
    } else if (arg === '--account' || arg.startsWith('--account=')) {
      const parsed = readSyncFlagValue(argv, i, '--account');
      i = parsed.nextIndex;
      if (!parsed.value) throw new Error('Missing value for --account');
      accountId = parsed.value;
    } else if (arg === '--worker-url' || arg.startsWith('--worker-url=')) {
      const parsed = readSyncFlagValue(argv, i, '--worker-url');
      i = parsed.nextIndex;
      if (!parsed.value) throw new Error('Missing value for --worker-url');
      workerUrl = parsed.value;
    }
  }

  return {
    mode,
    limit,
    ...(accountId ? { accountId } : {}),
    ...(workerUrl ? { workerUrl } : {}),
  };
}

/** Computes lowercase hex HMAC-SHA256 signature over `<timestampSec>.<rawBody>` for `/link/sync`. */
export async function signLinkBody(secret: string, timestampSec: string, rawBody: string): Promise<string> {
  if (!secret) throw new Error('LINK HMAC secret is required');
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestampSec}.${rawBody}`));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Validates the target Worker URL (HTTPS required except localhost/127.0.0.1 for local dev). */
export function assertEdgeWorkerUrl(rawUrl: string): URL {
  const u = new URL(rawUrl);
  if (u.protocol === 'https:' && u.hostname) return u;
  if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]')) {
    return u;
  }
  throw new Error(`Disallowed worker URL: ${rawUrl}`);
}

/** Signs and POSTs a compacted RAM sync batch to `<workerUrl>/link/sync`. */
export async function pushSyncBatchToEdge(params: {
  readonly workerUrl: string;
  readonly hmacSecret: string;
  readonly batch: EdgeSyncBatch;
  readonly fetchFn?: typeof fetch;
  readonly nowMs?: number;
}): Promise<EdgePushResult> {
  const target = assertEdgeWorkerUrl(params.workerUrl);
  const endpoint = `${target.origin}/link/sync`;
  const compactedMessages = params.batch.messages.map((m) => ({
    ...m,
    ...(typeof m.bodyText === 'string' && m.bodyText.length > EDGE_BODY_MAX_CHARS
      ? { bodyText: m.bodyText.slice(0, EDGE_BODY_MAX_CHARS) }
      : {}),
  }));
  const rawBody = JSON.stringify({
    ...params.batch,
    messages: compactedMessages,
  });
  const ts = String(Math.floor((params.nowMs ?? Date.now()) / 1000));
  const sig = await signLinkBody(params.hmacSecret, ts, rawBody);
  const fetchFn = params.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-assistwen-ts': ts,
      'x-assistwen-sig': sig,
    },
    body: rawBody,
  });
  if (!res.ok) {
    throw new Error(`Edge sync push failed (HTTP ${res.status})`);
  }
  return (await res.json()) as EdgePushResult;
}

async function parseImapMessageForEdge(
  msg: FetchMessageObject,
  acct: ImapAccount,
  identity: IdentityConfig,
  mailbox: string,
): Promise<EdgeSyncMessage> {
  const h = parseHeaders(msg.headers?.toString() ?? '');
  const messageId = (h['message-id'] ?? `<uid-${msg.uid}@${acct.id}>`).trim();
  const fromAddr = addressOf(h['from']);
  const subject = msg.envelope?.subject ?? h['subject'] ?? '';
  const isFromOwner = isOwnAddress(fromAddr, identity);

  let bodyText = '';
  let attachmentNames: string[] = [];
  if (msg.source) {
    const parsed = await simpleParser(msg.source, { skipHtmlToText: false });
    bodyText = (parsed.text ?? '').slice(0, EDGE_BODY_MAX_CHARS);
    attachmentNames = (parsed.attachments ?? [])
      .map((a) => a.filename ?? 'unnamed')
      .slice(0, 50);
  }

  const senderClass = classifySender({
    headers: h,
    subject,
    fromAddr,
    ownAddresses: identity.ownAddresses,
  });
  const mapped = mapAppleImapEnvelope({
    accountId: acct.id,
    messageId,
    fromAddr,
    toAddrs: (msg.envelope?.to ?? []).map((a) => a.address ?? '').filter(Boolean),
    subject,
    dateIso: (msg.envelope?.date instanceof Date ? msg.envelope.date : new Date()).toISOString(),
    folder: mailbox,
    bodyText,
    attachmentNames,
  });
  return {
    messageId: mapped.messageId,
    fromAddr: mapped.fromAddr,
    toAddrs: mapped.toAddrs,
    subject: mapped.subject,
    date: mapped.date,
    folder: mapped.folder,
    isFromOwner,
    bodyText: mapped.bodyText,
    attachmentNames: mapped.attachmentNames,
    senderClass,
  };
}

/** Reads Apple/IMAP mailbox messages strictly into RAM (zero SQLite disk writes). */
export async function fetchImapMessagesToMemory(
  acct: ImapAccount,
  identity: IdentityConfig,
  opts: {
    readonly limit?: number;
    readonly password?: string;
    readonly onProgress?: (mailbox: string, done: number) => void;
  } = {},
): Promise<EdgeSyncMessage[]> {
  const password = opts.password ?? (await keychainPassword(acct.keychainService, acct.login));
  const client = new ImapFlow({
    host: acct.host,
    port: 993,
    secure: true,
    auth: { user: acct.login, pass: password },
    logger: false,
  });

  const out: EdgeSyncMessage[] = [];
  await client.connect();
  try {
    for (const mailbox of acct.mailboxes) {
      let lock;
      try {
        lock = await client.getMailboxLock(mailbox);
      } catch {
        continue;
      }
      try {
        const count = typeof client.mailbox === 'object' ? client.mailbox.exists : 0;
        if (!count) continue;
        const from = Math.max(1, count - (opts.limit ?? 500) + 1);
        for await (const msg of client.fetch(`${from}:*`, {
          uid: true,
          envelope: true,
          flags: true,
          headers: true,
          source: true,
        })) {
          out.push(await parseImapMessageForEdge(msg, acct, identity, mailbox));
          if (out.length % 50 === 0) opts.onProgress?.(mailbox, out.length);
        }
      } finally {
        lock.release();
      }
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
  return out;
}

function unescapeXmlText(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Queries an iCloud CalDAV calendar over HTTPS and parses VEVENTs into RAM. */
export async function fetchAppleCalDavEventsToMemory(params: {
  readonly calDavUrl: string;
  readonly appleId: string;
  readonly appPassword: string;
  readonly startIso: string;
  readonly endIso: string;
  readonly fetchFn?: typeof fetch;
}): Promise<EdgeSyncEvent[]> {
  assertAppleCalDavHost(params.calDavUrl);
  const auth = buildAppleBasicAuthHeader(params.appleId, params.appPassword);
  const xmlBody = buildCalDavReportXml(params.startIso, params.endIso);
  const fetchFn = params.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  const res = await fetchFn(params.calDavUrl, {
    method: 'REPORT',
    headers: {
      authorization: auth,
      depth: '1',
      'content-type': 'application/xml; charset=utf-8',
    },
    body: xmlBody,
  });
  if (!res.ok) {
    throw new Error(`Apple CalDAV REPORT failed (HTTP ${res.status})`);
  }
  const xml = await res.text();
  const blocks = [...xml.matchAll(/<(?:\w+:)?calendar-data[^>]*>([\s\S]*?)<\/(?:\w+:)?calendar-data>/gi)];
  const events: EdgeSyncEvent[] = [];
  for (const block of blocks) {
    const ics = unescapeXmlText(block[1] ?? '');
    for (const ev of parseIcsEvents(ics)) {
      events.push({
        eventUid: ev.uid,
        provider: 'icloud',
        title: ev.summary,
        startAt: ev.startAt,
        endAt: ev.endAt,
        tz: ev.tz,
        busyStatus: ev.busyStatus,
      });
    }
  }
  return events;
}

export interface CloudflareOnlySyncOptions {
  readonly accounts: readonly ImapAccount[];
  readonly identity: IdentityConfig;
  readonly workerUrl: string;
  readonly hmacSecret: string;
  readonly limit?: number;
  readonly fetchFn?: typeof fetch;
  readonly readImapMessages?: (acct: ImapAccount, identity: IdentityConfig, limit: number) => Promise<EdgeSyncMessage[]>;
  readonly readCalendarEvents?: (acct: ImapAccount) => Promise<EdgeSyncEvent[]>;
  readonly readContacts?: (acct: ImapAccount) => Promise<EdgeSyncContact[]>;
  readonly onAccountDone?: (acct: ImapAccount, result: EdgePushResult) => void;
  readonly onAccountError?: (acct: ImapAccount, err: Error) => void;
}

export interface CloudflareOnlySyncSummary {
  readonly accountsSynced: number;
  readonly pushedMessages: number;
  readonly pushedEvents: number;
  readonly pushedContacts: number;
  readonly failures: number;
}

/** Checks whether a host belongs strictly to Apple iCloud / me.com domains. */
export function isAppleHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, '');
  return h === 'icloud.com' || h.endsWith('.icloud.com') || h === 'me.com' || h.endsWith('.me.com');
}

/** Builds a CalDAV calendar reader guarded strictly to Apple hosts so non-Apple passwords never hit iCloud. */
export function createAppleCalDavReader(params: {
  readonly calDavUrl: string;
  readonly getPassword: (acct: ImapAccount) => Promise<string>;
  readonly fetchFn?: typeof fetch;
  readonly nowMs?: number;
}): (acct: ImapAccount) => Promise<EdgeSyncEvent[]> {
  return async (acct) => {
    if (!isAppleHost(acct.host)) return [];
    const appPassword = await params.getPassword(acct);
    const now = params.nowMs ?? Date.now();
    return fetchAppleCalDavEventsToMemory({
      calDavUrl: params.calDavUrl,
      appleId: acct.login,
      appPassword,
      startIso: new Date(now).toISOString(),
      endIso: new Date(now + 7 * 86_400_000).toISOString(),
      fetchFn: params.fetchFn,
    });
  };
}

async function syncSingleAccountToEdge(
  acct: ImapAccount,
  opts: CloudflareOnlySyncOptions,
  limit: number,
): Promise<EdgePushResult> {
  const messages = opts.readImapMessages
    ? await opts.readImapMessages(acct, opts.identity, limit)
    : await fetchImapMessagesToMemory(acct, opts.identity, { limit });
  const events = opts.readCalendarEvents ? await opts.readCalendarEvents(acct) : [];
  const contacts = opts.readContacts ? await opts.readContacts(acct) : [];
  const provider: EdgeSyncBatch['provider'] = isAppleHost(acct.host) ? 'icloud' : 'imap';
  return pushSyncBatchToEdge({
    workerUrl: opts.workerUrl,
    hmacSecret: opts.hmacSecret,
    fetchFn: opts.fetchFn,
    batch: {
      accountId: acct.id,
      address: acct.login,
      provider,
      messages,
      events,
      contacts,
    },
  });
}

/**
 * Runs `--mode cloudflare-only` sync strictly in RAM, signing and pushing batches
 * to `<workerUrl>/link/sync` with zero local SQLite writes.
 */
export async function runCloudflareOnlySync(opts: CloudflareOnlySyncOptions): Promise<CloudflareOnlySyncSummary> {
  const limit = opts.limit ?? 500;
  let accountsSynced = 0;
  let pushedMessages = 0;
  let pushedEvents = 0;
  let pushedContacts = 0;
  let failures = 0;

  for (const acct of opts.accounts) {
    try {
      const result = await syncSingleAccountToEdge(acct, opts, limit);
      accountsSynced += 1;
      pushedMessages += result.syncedMessages;
      pushedEvents += result.syncedEvents;
      pushedContacts += result.syncedContacts ?? 0;
      opts.onAccountDone?.(acct, result);
    } catch (err) {
      failures += 1;
      opts.onAccountError?.(acct, err as Error);
    }
  }

  return { accountsSynced, pushedMessages, pushedEvents, pushedContacts, failures };
}
