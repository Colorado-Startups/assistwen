// SPDX-License-Identifier: Apache-2.0
// Google Workspace portable REST adapter (Gmail, Calendar v3, Drive v3 metadata compass).
// Designed for $0 CASA-exempt local-first desktop sync via BYO / Internal OAuth PKCE client.
// Never sends messages or deletes mail directly: produces draft and slot proposals only.

import { assertAllowedOrigin, base64UrlEncode } from './pkce.ts';
import { domainOf, orgDomain } from '../classify/headers.ts';

export const GOOGLE_ALLOWED_HOSTS = [
  'accounts.google.com',
  'oauth2.googleapis.com',
  'gmail.googleapis.com',
  'www.googleapis.com',
  'people.googleapis.com',
] as const;

export const GOOGLE_LEAST_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/contacts.readonly',
] as const;

export interface GoogleProfile {
  readonly emailAddress: string;
  readonly historyId?: string;
  readonly messagesTotal?: number;
  readonly threadsTotal?: number;
}

export interface GoogleMessageSummary {
  readonly id: string;
  readonly threadId: string;
  readonly fromAddr: string;
  readonly toAddrs: string[];
  readonly subject: string;
  readonly date: string;
  readonly snippet: string;
  readonly bodyText: string;
  readonly attachmentNames: string[];
  readonly listUnsubscribe?: string;
  readonly listUnsubscribePost?: string;
  readonly listId?: string;
}

export interface GoogleCalendarBusyWindow {
  readonly start: string;
  readonly end: string;
}

export interface GoogleCalendarEvent {
  readonly eventUid: string;
  readonly title: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly tz: string;
  readonly busyStatus: 'busy' | 'free';
  readonly attendees: string[];
}

export interface GoogleContact {
  readonly email: string;
  readonly name: string | null;
  readonly orgDomain: string;
  readonly vipTier: number;
  readonly notes?: string;
}

export interface GoogleDriveScroll {
  readonly fileId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly modifiedAt: string;
  readonly webUrl?: string;
  readonly sharedExternal: boolean;
}

export interface GmailDraftProposal {
  readonly endpoint: string;
  readonly method: 'POST';
  readonly headers: {
    readonly To: string;
    readonly Subject: string;
    readonly InReplyTo?: string;
  };
  readonly bodyText: string;
}

export interface CreatedGmailDraft {
  readonly draftId: string;
  readonly messageId?: string;
  readonly threadId?: string;
  readonly digestSha256: string;
}

export interface CreatedGoogleCalendarEvent {
  readonly eventId: string;
  readonly htmlLink?: string;
  readonly status: string;
  readonly digestSha256: string;
}

function headerValue(headers: ReadonlyArray<{ name?: string; value?: string }>, target: string): string {
  const found = headers.find((h) => h.name?.toLowerCase() === target.toLowerCase());
  return found?.value?.trim() ?? '';
}

function decodeBase64UrlText(data: string): string {
  const padded = data.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

interface GmailPart {
  readonly mimeType?: string;
  readonly filename?: string;
  readonly body?: { readonly data?: string };
  readonly parts?: GmailPart[];
}

function extractPlainAndAttachments(
  part: GmailPart | undefined,
  textParts: string[],
  attachmentNames: string[],
): void {
  if (!part) return;
  if (part.filename && part.filename.trim().length > 0) {
    attachmentNames.push(part.filename.trim());
  }
  if (part.mimeType === 'text/plain' && typeof part.body?.data === 'string' && !part.filename) {
    textParts.push(decodeBase64UrlText(part.body.data));
  }
  for (const child of part.parts ?? []) {
    extractPlainAndAttachments(child, textParts, attachmentNames);
  }
}

/** Builds a Google PKCE S256 authorization URL constrained to Google Workspace hosts. */
export function buildGoogleAuthUrl(params: {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly codeChallenge: string;
  readonly scopes?: readonly string[];
}): string {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', params.clientId);
  u.searchParams.set('redirect_uri', params.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', (params.scopes ?? GOOGLE_LEAST_SCOPES).join(' '));
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  u.searchParams.set('state', params.state);
  u.searchParams.set('code_challenge', params.codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

function googleFetch(
  fetchFn: typeof fetch,
  endpoint: string,
  bearer: string,
  init: RequestInit = {},
): Promise<Response> {
  assertAllowedOrigin(endpoint, GOOGLE_ALLOWED_HOSTS);
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${bearer}`);
  return fetchFn(endpoint, {
    ...init,
    headers,
    redirect: 'error',
    signal: init.signal ?? AbortSignal.timeout(10_000),
  });
}

const MAX_GMAIL_HISTORY_PAGES = 50;

function pickLatestHistoryId(current: string, candidate: string | undefined): string {
  const base = current.trim();
  if (typeof candidate !== 'string') return base;
  const trimmed = candidate.trim();
  if (!trimmed) return base;
  if (/^\d+$/.test(base)) {
    return /^\d+$/.test(trimmed) && BigInt(trimmed) > BigInt(base) ? trimmed : base;
  }
  return trimmed;
}

/** Fetches incremental Gmail history IDs starting from `startHistoryId`, consuming all pages before returning the checkpoint. */
export async function listGmailHistory(
  fetchFn: typeof fetch,
  bearer: string,
  startHistoryId: string,
): Promise<{ readonly messageIds: string[]; readonly nextHistoryId: string }> {
  const ids = new Set<string>();
  const seenPageTokens = new Set<string>();
  let latestHistoryId = startHistoryId;
  let pageToken: string | undefined;
  let pages = 0;

  for (;;) {
    pages += 1;
    if (pages > MAX_GMAIL_HISTORY_PAGES) {
      throw new Error('Gmail history pagination limit exceeded');
    }
    const qs = new URLSearchParams({
      startHistoryId,
      historyTypes: 'messageAdded',
    });
    if (pageToken) qs.set('pageToken', pageToken);
    const endpoint = `https://gmail.googleapis.com/gmail/v1/users/me/history?${qs.toString()}`;
    const res = await googleFetch(fetchFn, endpoint, bearer);
    if (!res.ok) throw new Error(`Gmail history failed (HTTP ${res.status})`);
    const data = (await res.json()) as {
      historyId?: string;
      nextPageToken?: unknown;
      history?: Array<{ messagesAdded?: Array<{ message?: { id?: string } }> }>;
    };
    for (const h of data.history ?? []) {
      for (const m of h.messagesAdded ?? []) {
        const msgId = typeof m.message?.id === 'string' ? m.message.id.trim() : '';
        if (msgId) ids.add(msgId);
      }
    }
    latestHistoryId = pickLatestHistoryId(latestHistoryId, data.historyId);

    if (data.nextPageToken === undefined || data.nextPageToken === '') {
      break;
    }
    if (typeof data.nextPageToken !== 'string') {
      throw new Error('Invalid Gmail history nextPageToken');
    }
    const nextToken = data.nextPageToken.trim();
    if (!nextToken) {
      throw new Error('Invalid Gmail history nextPageToken');
    }
    if (seenPageTokens.has(nextToken)) {
      throw new Error('Gmail history pagination loop detected');
    }
    seenPageTokens.add(nextToken);
    pageToken = nextToken;
  }

  return {
    messageIds: [...ids],
    nextHistoryId: latestHistoryId,
  };
}

/** Parses a Gmail REST message payload into plain-text summary + metadata only (never HTML or attachment bytes). */
export function parseGmailMessage(raw: Record<string, unknown>): GoogleMessageSummary {
  const payload = (raw['payload'] as {
    headers?: Array<{ name?: string; value?: string }>;
    mimeType?: string;
    filename?: string;
    body?: { data?: string };
    parts?: GmailPart[];
  }) ?? {};
  const headers = payload.headers ?? [];
  const textParts: string[] = [];
  const attachmentNames: string[] = [];
  extractPlainAndAttachments(payload, textParts, attachmentNames);

  const rawDate = headerValue(headers, 'Date');
  const parsedDate = rawDate ? new Date(rawDate) : new Date(Number(raw['internalDate'] ?? 0));
  const isoDate = Number.isNaN(parsedDate.getTime()) ? new Date(0).toISOString() : parsedDate.toISOString();
  const listUnsub = headerValue(headers, 'List-Unsubscribe');
  const listUnsubPost = headerValue(headers, 'List-Unsubscribe-Post');
  const listId = headerValue(headers, 'List-ID');

  return {
    id: String(raw['id'] ?? ''),
    threadId: String(raw['threadId'] ?? ''),
    fromAddr: headerValue(headers, 'From'),
    toAddrs: headerValue(headers, 'To')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    subject: headerValue(headers, 'Subject'),
    date: isoDate,
    snippet: typeof raw['snippet'] === 'string' ? raw['snippet'] : '',
    bodyText: textParts.join('\n').trim() || (typeof raw['snippet'] === 'string' ? raw['snippet'] : ''),
    attachmentNames,
    ...(listUnsub ? { listUnsubscribe: listUnsub } : {}),
    ...(listUnsubPost ? { listUnsubscribePost: listUnsubPost } : {}),
    ...(listId ? { listId } : {}),
  };
}

/** Fetches authenticated Gmail profile metadata including email address and current historyId. */
export async function fetchGoogleProfile(fetchFn: typeof fetch, bearer: string): Promise<GoogleProfile> {
  const endpoint = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';
  const res = await googleFetch(fetchFn, endpoint, bearer);
  if (!res.ok) throw new Error(`Google profile failed (HTTP ${res.status})`);
  const raw = (await res.json()) as {
    emailAddress?: unknown;
    historyId?: unknown;
    messagesTotal?: unknown;
    threadsTotal?: unknown;
  };
  const emailAddress = typeof raw.emailAddress === 'string' ? raw.emailAddress.trim().toLowerCase() : '';
  if (!emailAddress) {
    throw new Error('Google profile missing emailAddress');
  }
  return {
    emailAddress,
    ...(typeof raw.historyId === 'string' && raw.historyId ? { historyId: raw.historyId } : {}),
    ...(typeof raw.messagesTotal === 'number' ? { messagesTotal: raw.messagesTotal } : {}),
    ...(typeof raw.threadsTotal === 'number' ? { threadsTotal: raw.threadsTotal } : {}),
  };
}

/** Fetches and parses a single Gmail message by ID (plain text + metadata only). */
export async function getGmailMessage(
  fetchFn: typeof fetch,
  bearer: string,
  messageId: string,
): Promise<GoogleMessageSummary> {
  const endpoint = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=full`;
  const res = await googleFetch(fetchFn, endpoint, bearer);
  if (!res.ok) throw new Error(`Gmail message fetch failed (HTTP ${res.status})`);
  const raw = (await res.json()) as Record<string, unknown>;
  return parseGmailMessage(raw);
}

/** Lists and fetches recent Gmail messages capped for Edge backfill or incremental history sync. */
export async function listGmailRecentMessages(
  fetchFn: typeof fetch,
  bearer: string,
  optionsOrMax: number | { readonly maxResults?: number; readonly query?: string } = 20,
): Promise<GoogleMessageSummary[]> {
  const rawMax = typeof optionsOrMax === 'number' ? optionsOrMax : (optionsOrMax.maxResults ?? 20);
  const capped = Math.min(50, Math.max(1, Math.trunc(rawMax)));
  const query = typeof optionsOrMax === 'object' ? optionsOrMax.query?.trim() : undefined;
  const qs = new URLSearchParams({ maxResults: String(capped) });
  if (query) qs.set('q', query);
  const listEndpoint = `https://gmail.googleapis.com/gmail/v1/users/me/messages?${qs.toString()}`;
  const res = await googleFetch(fetchFn, listEndpoint, bearer);
  if (!res.ok) throw new Error(`Gmail messages.list failed (HTTP ${res.status})`);
  const json = (await res.json()) as { messages?: Array<{ id?: string }> };
  const ids = (json.messages ?? [])
    .map((m) => m.id?.trim() ?? '')
    .filter(Boolean)
    .slice(0, capped);
  const out: GoogleMessageSummary[] = [];
  for (const id of ids) {
    try {
      out.push(await getGmailMessage(fetchFn, bearer, id));
    } catch (err) {
      if (!/HTTP 404/.test((err as Error).message)) throw err;
    }
  }
  return out;
}

/** Queries Google Calendar v3 free/busy windows without creating or mutating events. */
export async function queryGoogleFreeBusy(
  fetchFn: typeof fetch,
  bearer: string,
  timeMin: string,
  timeMax: string,
  calendarIds: readonly string[] = ['primary'],
): Promise<GoogleCalendarBusyWindow[]> {
  const endpoint = 'https://www.googleapis.com/calendar/v3/freeBusy';
  const res = await googleFetch(fetchFn, endpoint, bearer, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      timeMin,
      timeMax,
      items: calendarIds.map((id) => ({ id })),
    }),
  });
  if (!res.ok) {
    if (res.status === 403) {
      throw new Error(
        'Google Calendar freeBusy access denied (HTTP 403); reconnect Google OAuth to grant calendar.freebusy scope',
      );
    }
    throw new Error(`Google Calendar freeBusy failed (HTTP ${res.status})`);
  }
  const json = (await res.json()) as {
    calendars?: Record<
      string,
      {
        busy?: Array<{ start?: string; end?: string }>;
        errors?: Array<{ domain?: string; reason?: string }>;
      }
    >;
  };
  const busy: GoogleCalendarBusyWindow[] = [];
  const calErrors: string[] = [];
  for (const [calId, cal] of Object.entries(json.calendars ?? {})) {
    if (Array.isArray(cal.errors) && cal.errors.length > 0) {
      const reasons = cal.errors
        .map((e) => e.reason || e.domain || 'unknown')
        .join(', ');
      calErrors.push(`${calId}: ${reasons}`);
      continue;
    }
    for (const slot of cal.busy ?? []) {
      if (slot.start && slot.end) busy.push({ start: slot.start, end: slot.end });
    }
  }
  if (calErrors.length > 0) {
    throw new Error(
      `Google Calendar freeBusy unavailable (${calErrors.join('; ')}); check calendar permissions or reconnect Google OAuth with calendar.freebusy scope`,
    );
  }
  return busy;
}

/** Lists recent Google Drive file metadata manifests (no binary file content downloaded). */
export async function listGoogleDriveScrolls(
  fetchFn: typeof fetch,
  bearer: string,
  pageSize = 20,
): Promise<GoogleDriveScroll[]> {
  const fields = 'files(id,name,mimeType,size,modifiedTime,webViewLink,shared)';
  const endpoint = `https://www.googleapis.com/drive/v3/files?pageSize=${Math.min(50, Math.max(1, pageSize))}&orderBy=modifiedTime%20desc&q=trashed%3Dfalse&fields=${encodeURIComponent(fields)}`;
  const res = await googleFetch(fetchFn, endpoint, bearer);
  if (!res.ok) throw new Error(`Google Drive files.list failed (HTTP ${res.status})`);
  const json = (await res.json()) as {
    files?: Array<{
      id?: string;
      name?: string;
      mimeType?: string;
      size?: string;
      modifiedTime?: string;
      webViewLink?: string;
      shared?: boolean;
    }>;
  };
  return (json.files ?? []).map((f) => ({
    fileId: f.id ?? '',
    name: f.name ?? 'untitled',
    mimeType: f.mimeType ?? 'application/octet-stream',
    sizeBytes: Number.parseInt(f.size ?? '0', 10) || 0,
    modifiedAt: f.modifiedTime ?? new Date(0).toISOString(),
    ...(f.webViewLink ? { webUrl: f.webViewLink } : {}),
    sharedExternal: Boolean(f.shared),
  }));
}

/** Constructs an approval-gated Gmail draft proposal (targets drafts.create only, never messages.send). */
export function buildGmailDraftProposal(params: {
  readonly toAddr: string;
  readonly subject: string;
  readonly bodyText: string;
  readonly inReplyTo?: string;
}): GmailDraftProposal {
  return {
    endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/drafts',
    method: 'POST',
    headers: {
      To: params.toAddr.replace(/[\r\n]/g, ' ').trim(),
      Subject: params.subject.replace(/[\r\n]/g, ' ').trim(),
      ...(params.inReplyTo ? { InReplyTo: params.inReplyTo.replace(/[\r\n]/g, '').trim() } : {}),
    },
    bodyText: params.bodyText,
  };
}

function normalizeEventTime(raw: { readonly dateTime?: string; readonly date?: string } | undefined, fallback: string): string {
  if (raw?.dateTime) {
    const d = new Date(raw.dateTime);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (raw?.date) {
    const d = new Date(`${raw.date}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return fallback;
}

/** Lists Google Calendar v3 events within `[timeMin, timeMax]` normalized for local/edge calendar sync. */
export async function listGoogleCalendarEvents(
  fetchFn: typeof fetch,
  bearer: string,
  timeMin: string,
  timeMax: string,
  options: { readonly calendarId?: string; readonly maxResults?: number } = {},
): Promise<GoogleCalendarEvent[]> {
  const calendarId = options.calendarId?.trim() || 'primary';
  const maxResults = Math.min(50, Math.max(1, Math.trunc(options.maxResults ?? 20)));
  const qs = new URLSearchParams({
    singleEvents: 'true',
    orderBy: 'startTime',
    timeMin,
    timeMax,
    maxResults: String(maxResults),
  });
  const endpoint = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${qs.toString()}`;
  const res = await googleFetch(fetchFn, endpoint, bearer);
  if (!res.ok) throw new Error(`Google Calendar events.list failed (HTTP ${res.status})`);
  const json = (await res.json()) as {
    items?: Array<{
      id?: string;
      iCalUID?: string;
      summary?: string;
      transparency?: string;
      start?: { dateTime?: string; date?: string; timeZone?: string };
      end?: { dateTime?: string; date?: string; timeZone?: string };
      attendees?: Array<{ email?: string }>;
    }>;
  };
  return (json.items ?? [])
    .filter((ev) => Boolean(ev.id || ev.iCalUID))
    .map((ev) => ({
      eventUid: (ev.id || ev.iCalUID || '').trim(),
      title: (ev.summary ?? 'Busy').trim() || 'Busy',
      startAt: normalizeEventTime(ev.start, timeMin),
      endAt: normalizeEventTime(ev.end, timeMax),
      tz: ev.start?.timeZone ?? ev.end?.timeZone ?? 'UTC',
      busyStatus: ev.transparency === 'transparent' ? 'free' : 'busy',
      attendees: (ev.attendees ?? [])
        .map((a) => a.email?.trim().toLowerCase() ?? '')
        .filter(Boolean),
    }));
}

/** Lists Google Contacts from People API with VIP tier and org domain extraction. */
export async function listGoogleContacts(
  fetchFn: typeof fetch,
  bearer: string,
  pageSize = 50,
): Promise<GoogleContact[]> {
  const capped = Math.min(100, Math.max(1, Math.trunc(pageSize)));
  const qs = new URLSearchParams({
    personFields: 'names,emailAddresses,organizations,memberships,biographies',
    pageSize: String(capped),
  });
  const endpoint = `https://people.googleapis.com/v1/people/me/connections?${qs.toString()}`;
  const res = await googleFetch(fetchFn, endpoint, bearer);
  if (!res.ok) throw new Error(`Google People connections.list failed (HTTP ${res.status})`);
  const json = (await res.json()) as {
    connections?: Array<{
      names?: Array<{ displayName?: string }>;
      emailAddresses?: Array<{ value?: string; metadata?: { primary?: boolean } }>;
      organizations?: Array<{ name?: string; domain?: string }>;
      memberships?: Array<{ contactGroupMembership?: { contactGroupId?: string } }>;
      biographies?: Array<{ value?: string }>;
    }>;
  };
  const out: GoogleContact[] = [];
  const seen = new Set<string>();
  for (const person of json.connections ?? []) {
    const primaryEmail = person.emailAddresses?.find((e) => e.metadata?.primary)?.value ?? person.emailAddresses?.[0]?.value;
    const email = primaryEmail?.trim().toLowerCase() ?? '';
    if (!email || !email.includes('@') || seen.has(email)) continue;
    seen.add(email);
    const name = person.names?.[0]?.displayName?.trim() || null;
    const explicitDomain = person.organizations?.[0]?.domain?.trim().toLowerCase() ?? '';
    const extractedDomain = orgDomain(explicitDomain || domainOf(email));
    const isStarred = (person.memberships ?? []).some(
      (m) => m.contactGroupMembership?.contactGroupId === 'starred',
    );
    const bio = person.biographies?.[0]?.value?.trim();
    const orgName = person.organizations?.[0]?.name?.trim();
    const notes = bio || orgName || undefined;
    out.push({
      email,
      name,
      orgDomain: extractedDomain,
      vipTier: isStarred ? 2 : 1,
      ...(notes ? { notes } : {}),
    });
  }
  return out;
}

/** Builds the canonical plain-text proposal string pinned by Wax Seal SHA-256 for Gmail drafts. */
export function canonicalGmailDraftPayload(params: {
  readonly toAddr: string;
  readonly subject: string;
  readonly bodyText: string;
}): string {
  const toAddr = params.toAddr.replace(/[\r\n]/g, ' ').trim();
  const subject = params.subject.replace(/[\r\n]/g, ' ').trim();
  return `To: ${toAddr}\nSubject: ${subject}\n\n${params.bodyText}`;
}

/** Builds the canonical plain-text proposal string pinned by Wax Seal SHA-256 for Calendar events. */
export function canonicalCalendarEventPayload(params: {
  readonly title: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly attendees?: readonly string[];
}): string {
  const title = params.title.replace(/[\r\n]/g, ' ').trim();
  const attendees = (params.attendees ?? []).map((a) => a.replace(/[\r\n]/g, '').trim()).filter(Boolean);
  return `Event: ${title}\nWhen: ${params.startAt} to ${params.endAt}\nAttendees: ${attendees.join(', ')}`;
}

/** Computes lowercase hex SHA-256 digest over UTF-8 canonical plain-text payload. */
export async function computeWaxSealDigest(payloadText: string): Promise<string> {
  const bytes = new TextEncoder().encode(payloadText);
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function assertWaxSealDigest(sealedDigestSha256: string | undefined, canonicalPayload: string): Promise<string> {
  const presented = typeof sealedDigestSha256 === 'string' ? sealedDigestSha256.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(presented)) {
    throw new Error('Verified Wax Seal SHA-256 digest is required');
  }
  const expected = await computeWaxSealDigest(canonicalPayload);
  let diff = presented.length ^ expected.length;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= presented.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  if (diff !== 0) {
    throw new Error('Wax Seal SHA-256 digest mismatch');
  }
  return expected;
}

/**
 * Creates a Gmail draft ONLY (never sends email) after verifying a matching Wax Seal SHA-256 digest
 * against the canonical plain-text proposal payload.
 */
export async function createGmailDraft(
  fetchFn: typeof fetch,
  bearer: string,
  params: {
    readonly toAddr: string;
    readonly subject: string;
    readonly bodyText: string;
    readonly inReplyTo?: string;
    readonly threadId?: string;
    readonly sealedDigestSha256: string;
  },
): Promise<CreatedGmailDraft> {
  const canonical = canonicalGmailDraftPayload(params);
  const digestSha256 = await assertWaxSealDigest(params.sealedDigestSha256, canonical);
  const endpoint = 'https://gmail.googleapis.com/gmail/v1/users/me/drafts';
  assertAllowedOrigin(endpoint, GOOGLE_ALLOWED_HOSTS);

  const cleanTo = params.toAddr.replace(/[\r\n]/g, ' ').trim();
  const cleanSubject = params.subject.replace(/[\r\n]/g, ' ').trim();
  const cleanReplyTo = params.inReplyTo?.replace(/[\r\n]/g, '').trim();
  const headers = [
    `To: ${cleanTo}`,
    `Subject: ${cleanSubject}`,
    ...(cleanReplyTo ? [`In-Reply-To: ${cleanReplyTo}`, `References: ${cleanReplyTo}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
  ];
  const rawMime = `${headers.join('\r\n')}\r\n\r\n${params.bodyText}`;
  const raw = base64UrlEncode(new TextEncoder().encode(rawMime));

  const res = await googleFetch(fetchFn, endpoint, bearer, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      message: {
        raw,
        ...(params.threadId?.trim() ? { threadId: params.threadId.trim() } : {}),
      },
    }),
  });
  if (!res.ok) throw new Error(`Gmail drafts.create failed (HTTP ${res.status})`);
  const json = (await res.json()) as {
    id?: string;
    message?: { id?: string; threadId?: string };
  };
  return {
    draftId: json.id ?? '',
    ...(json.message?.id ? { messageId: json.message.id } : {}),
    ...(json.message?.threadId ? { threadId: json.message.threadId } : {}),
    digestSha256,
  };
}

/**
 * Creates a Google Calendar event after verifying a matching Wax Seal SHA-256 digest
 * against the canonical plain-text proposal payload.
 */
export async function createGoogleCalendarEvent(
  fetchFn: typeof fetch,
  bearer: string,
  params: {
    readonly title: string;
    readonly startAt: string;
    readonly endAt: string;
    readonly attendees?: readonly string[];
    readonly description?: string;
    readonly timeZone?: string;
    readonly calendarId?: string;
    readonly sealedDigestSha256: string;
  },
): Promise<CreatedGoogleCalendarEvent> {
  const canonical = canonicalCalendarEventPayload(params);
  const digestSha256 = await assertWaxSealDigest(params.sealedDigestSha256, canonical);
  const calendarId = params.calendarId?.trim() || 'primary';
  const endpoint = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
  assertAllowedOrigin(endpoint, GOOGLE_ALLOWED_HOSTS);

  const cleanTitle = params.title.replace(/[\r\n]/g, ' ').trim();
  const cleanAttendees = (params.attendees ?? []).map((a) => a.replace(/[\r\n]/g, '').trim()).filter(Boolean);
  const res = await googleFetch(fetchFn, endpoint, bearer, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      summary: cleanTitle,
      ...(params.description ? { description: params.description } : {}),
      start: { dateTime: params.startAt, ...(params.timeZone ? { timeZone: params.timeZone } : {}) },
      end: { dateTime: params.endAt, ...(params.timeZone ? { timeZone: params.timeZone } : {}) },
      ...(cleanAttendees.length > 0 ? { attendees: cleanAttendees.map((email) => ({ email })) } : {}),
    }),
  });
  if (!res.ok) throw new Error(`Google Calendar events.insert failed (HTTP ${res.status})`);
  const json = (await res.json()) as {
    id?: string;
    htmlLink?: string;
    status?: string;
  };
  return {
    eventId: json.id ?? '',
    ...(json.htmlLink ? { htmlLink: json.htmlLink } : {}),
    status: json.status ?? 'confirmed',
    digestSha256,
  };
}
