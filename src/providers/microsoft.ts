// SPDX-License-Identifier: Apache-2.0
// Microsoft 365 Graph portable REST adapter (delta mail, calendarView, OneDrive scrolls).
// Zero @azure/msal-node dependency: relies strictly on Web Crypto PKCE + fetch against graph.microsoft.com.

import { assertAllowedOrigin } from './pkce.ts';

export const MS_ALLOWED_HOSTS = [
  'login.microsoftonline.com',
  'graph.microsoft.com',
] as const;

export const MS_LEAST_SCOPES = [
  'offline_access',
  'Mail.ReadWrite',
  'Mail.Send',
  'Calendars.ReadWrite',
  'Files.Read',
] as const;

export const GRAPH_INLINE_ATTACHMENT_LIMIT = 3 * 1024 * 1024;
export const GRAPH_UPLOAD_SESSION_LIMIT = 150 * 1024 * 1024;

export interface GraphDeltaMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly fromAddr: string;
  readonly toAddrs: string[];
  readonly subject: string;
  readonly receivedDateTime: string;
  readonly bodyPreview: string;
  readonly hasAttachments: boolean;
  readonly removed?: boolean;
}

export interface GraphCalendarSlot {
  readonly uid: string;
  readonly subject: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly tz: string;
  readonly busyStatus: string;
}

export interface GraphCalendarViewResult {
  readonly events: GraphCalendarSlot[];
  readonly truncated: boolean;
}

export interface FetchGraphCalendarViewOptions {
  readonly pageSize?: number;
  readonly maxPages?: number;
  readonly maxEvents?: number;
}

export interface GraphAttachmentPlan {
  readonly mode: 'inline_file_attachment' | 'create_upload_session' | 'share_link_only';
  readonly endpoint?: string;
  readonly sizeBytes: number;
}

/** Builds a Microsoft identity platform PKCE S256 authorize URL. */
export function buildMicrosoftAuthUrl(params: {
  readonly tenant?: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly codeChallenge: string;
  readonly scopes?: readonly string[];
}): string {
  const tenant = params.tenant ?? 'common';
  const u = new URL(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`);
  u.searchParams.set('client_id', params.clientId);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('redirect_uri', params.redirectUri);
  u.searchParams.set('scope', (params.scopes ?? MS_LEAST_SCOPES).join(' '));
  u.searchParams.set('state', params.state);
  u.searchParams.set('code_challenge', params.codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

interface RawGraphDeltaItem {
  id?: string;
  conversationId?: string;
  from?: { emailAddress?: { address?: string } };
  toRecipients?: Array<{ emailAddress?: { address?: string } }>;
  subject?: string;
  receivedDateTime?: string;
  bodyPreview?: string;
  hasAttachments?: boolean;
  '@removed'?: unknown;
}

function mapGraphDeltaItem(item: RawGraphDeltaItem): GraphDeltaMessage {
  if (item['@removed'] !== undefined && item['@removed'] !== null) {
    return {
      id: item.id ?? '',
      conversationId: item.conversationId ?? '',
      fromAddr: '',
      toAddrs: [],
      subject: '',
      receivedDateTime: item.receivedDateTime ?? new Date(0).toISOString(),
      bodyPreview: '',
      hasAttachments: false,
      removed: true,
    };
  }
  return {
    id: item.id ?? '',
    conversationId: item.conversationId ?? '',
    fromAddr: item.from?.emailAddress?.address ?? '',
    toAddrs: (item.toRecipients ?? []).map((r) => r.emailAddress?.address ?? '').filter(Boolean),
    subject: item.subject ?? '',
    receivedDateTime: item.receivedDateTime ?? new Date(0).toISOString(),
    bodyPreview: item.bodyPreview ?? '',
    hasAttachments: Boolean(item.hasAttachments),
  };
}

/**
 * Fetches Inbox `/delta` pages safely. Refuses `@odata.nextLink` or `@odata.deltaLink`
 * targeting any host outside `graph.microsoft.com`.
 */
export async function fetchGraphInboxDelta(
  fetchFn: typeof fetch,
  bearer: string,
  cursorUrl?: string,
  maxMessages = 200,
): Promise<{ readonly messages: GraphDeltaMessage[]; readonly deltaLink: string | null }> {
  const startUrl =
    cursorUrl ??
    'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$select=id,conversationId,from,toRecipients,subject,receivedDateTime,bodyPreview,hasAttachments';
  let nextUrl: string | null = startUrl;
  let deltaLink: string | null = null;
  const messages: GraphDeltaMessage[] = [];
  const cap = Math.max(1, Math.trunc(maxMessages));
  const pageSize = Math.min(50, cap);

  for (let page = 0; page < 10 && nextUrl !== null && messages.length < cap; page += 1) {
    assertAllowedOrigin(nextUrl, MS_ALLOWED_HOSTS);
    const res = await fetchFn(nextUrl, {
      headers: { authorization: `Bearer ${bearer}`, Prefer: `odata.maxpagesize=${pageSize}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Microsoft Graph delta failed (HTTP ${res.status})`);
    const body = (await res.json()) as {
      value?: RawGraphDeltaItem[];
      '@odata.nextLink'?: string;
      '@odata.deltaLink'?: string;
    };
    for (const item of body.value ?? []) messages.push(mapGraphDeltaItem(item));

    if (typeof body['@odata.deltaLink'] === 'string') {
      assertAllowedOrigin(body['@odata.deltaLink'], MS_ALLOWED_HOSTS);
      deltaLink = body['@odata.deltaLink'];
      nextUrl = null;
    } else if (typeof body['@odata.nextLink'] === 'string') {
      assertAllowedOrigin(body['@odata.nextLink'], MS_ALLOWED_HOSTS);
      nextUrl = body['@odata.nextLink'];
    } else {
      nextUrl = null;
    }
  }

  return { messages, deltaLink: deltaLink ?? nextUrl };
}

const WINDOWS_TO_IANA: Readonly<Record<string, string>> = {
  'Pacific Standard Time': 'America/Los_Angeles',
  'Mountain Standard Time': 'America/Denver',
  'US Mountain Standard Time': 'America/Phoenix',
  'Central Standard Time': 'America/Chicago',
  'Eastern Standard Time': 'America/New_York',
  'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'Atlantic Standard Time': 'America/Halifax',
  'GMT Standard Time': 'Europe/London',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Romance Standard Time': 'Europe/Paris',
  'E. Europe Standard Time': 'Europe/Bucharest',
  'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'New Zealand Standard Time': 'Pacific/Auckland',
};

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(new Date(utcMs));
  const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
    const val = parts.find((p) => p.type === type)?.value;
    return val === undefined ? 0 : Number(val);
  };
  const hourRaw = lookup('hour');
  const hour = hourRaw === 24 ? 0 : hourRaw;
  const asUtc = Date.UTC(
    lookup('year'),
    lookup('month') - 1,
    lookup('day'),
    hour,
    lookup('minute'),
    lookup('second'),
  );
  const baseSecMs = Math.floor(utcMs / 1000) * 1000;
  return asUtc - baseSecMs;
}

/** Normalizes a Microsoft Graph calendar `dateTime` + `timeZone` pair to a canonical UTC ISO timestamp. */
export function normalizeGraphDateTimeToUtc(
  raw: string | undefined,
  timeZone: string | undefined,
  fallbackIso: string,
): string {
  const trimmed = raw?.trim();
  if (!trimmed) return fallbackIso;
  if (/(?:[Zz]|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    const d = new Date(trimmed);
    if (Number.isNaN(d.getTime())) throw new Error(`Invalid Graph calendar timestamp: ${trimmed}`);
    return d.toISOString();
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(trimmed);
  if (!m) throw new Error(`Invalid Graph calendar timestamp: ${trimmed}`);
  const [, year, month, day, hour, minute, second, frac] = m;
  const ms = Number((frac ?? '').slice(0, 3).padEnd(3, '0'));
  const wallUtcMs = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    ms,
  );
  const tz = (timeZone ?? 'UTC').trim();
  if (!tz || /^(utc|etc\/utc|gmt|etc\/gmt|coordinated universal time)$/i.test(tz)) {
    return new Date(wallUtcMs).toISOString();
  }
  const offMatch = /^(?:(?:UTC|GMT)\s*)?([+-])(\d{1,2})(?::?(\d{2}))?$/i.exec(tz);
  if (offMatch) {
    const sign = offMatch[1] === '-' ? -1 : 1;
    const oh = Number(offMatch[2]);
    const om = Number(offMatch[3] ?? '0');
    return new Date(wallUtcMs - sign * (oh * 60 + om) * 60_000).toISOString();
  }
  const ianaTz = WINDOWS_TO_IANA[tz] ?? tz;
  const pass1 = wallUtcMs - getTimeZoneOffsetMs(wallUtcMs, ianaTz);
  const pass2 = wallUtcMs - getTimeZoneOffsetMs(pass1, ianaTz);
  return new Date(pass2).toISOString();
}

/**
 * Reads Microsoft Graph `me/calendarView` windows into normalized UTC calendar busy slots.
 * Requests `Prefer: outlook.timezone="UTC"`, follows `@odata.nextLink` across pages with origin
 * and loop guards, and reports `truncated: true` if page or event caps stop pagination early.
 */
export async function fetchGraphCalendarView(
  fetchFn: typeof fetch,
  bearer: string,
  startIso: string,
  endIso: string,
  options?: FetchGraphCalendarViewOptions,
): Promise<GraphCalendarViewResult> {
  const pageSize = Math.max(1, Math.min(1000, Math.trunc(options?.pageSize ?? 100)));
  const maxPages = Math.max(1, Math.trunc(options?.maxPages ?? 10));
  const maxEvents = Math.max(1, Math.trunc(options?.maxEvents ?? 500));

  const startUrl = `https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=${encodeURIComponent(startIso)}&endDateTime=${encodeURIComponent(endIso)}&$top=${pageSize}&$select=id,subject,start,end,showAs`;
  let nextUrl: string | null = startUrl;
  const seenUrls = new Set<string>([startUrl]);
  const seenUids = new Set<string>();
  const events: GraphCalendarSlot[] = [];
  let truncated = false;

  for (let page = 0; page < maxPages && nextUrl !== null; page += 1) {
    assertAllowedOrigin(nextUrl, MS_ALLOWED_HOSTS);
    const res = await fetchFn(nextUrl, {
      headers: {
        authorization: `Bearer ${bearer}`,
        Prefer: 'outlook.timezone="UTC"',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Microsoft Graph calendarView failed (HTTP ${res.status})`);
    const json = (await res.json()) as {
      value?: Array<{
        id?: string;
        subject?: string;
        showAs?: string;
        start?: { dateTime?: string; timeZone?: string };
        end?: { dateTime?: string; timeZone?: string };
      }>;
      '@odata.nextLink'?: unknown;
    };

    for (const ev of json.value ?? []) {
      const uid = ev.id ?? '';
      if (uid && seenUids.has(uid)) continue;
      if (events.length >= maxEvents) {
        truncated = true;
        nextUrl = null;
        break;
      }
      if (uid) seenUids.add(uid);
      events.push({
        uid,
        subject: ev.subject ?? 'Busy',
        startAt: normalizeGraphDateTimeToUtc(ev.start?.dateTime, ev.start?.timeZone, startIso),
        endAt: normalizeGraphDateTimeToUtc(ev.end?.dateTime, ev.end?.timeZone, endIso),
        tz: ev.start?.timeZone ?? 'UTC',
        busyStatus: ev.showAs ?? 'busy',
      });
    }

    if (truncated) break;

    const rawNext = json['@odata.nextLink'];
    if (typeof rawNext === 'string') {
      const trimmed = rawNext.trim();
      if (!trimmed) throw new Error('Microsoft Graph calendarView returned blank @odata.nextLink');
      assertAllowedOrigin(trimmed, MS_ALLOWED_HOSTS);
      if (seenUrls.has(trimmed)) {
        throw new Error('Microsoft Graph calendarView pagination loop detected');
      }
      seenUrls.add(trimmed);
      nextUrl = trimmed;
    } else if (rawNext !== undefined && rawNext !== null) {
      throw new Error('Microsoft Graph calendarView returned invalid @odata.nextLink');
    } else {
      nextUrl = null;
    }
  }

  if (nextUrl !== null) truncated = true;
  return { events, truncated };
}

/** Selects the Microsoft Graph draft attachment transport based on file byte size. */
export function buildGraphAttachmentPlan(messageId: string, sizeBytes: number): GraphAttachmentPlan {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
    throw new Error('Attachment sizeBytes must be non-negative');
  }
  const encodedId = encodeURIComponent(messageId);
  if (sizeBytes <= GRAPH_INLINE_ATTACHMENT_LIMIT) {
    return {
      mode: 'inline_file_attachment',
      endpoint: `https://graph.microsoft.com/v1.0/me/messages/${encodedId}/attachments`,
      sizeBytes,
    };
  }
  if (sizeBytes <= GRAPH_UPLOAD_SESSION_LIMIT) {
    return {
      mode: 'create_upload_session',
      endpoint: `https://graph.microsoft.com/v1.0/me/messages/${encodedId}/attachments/createUploadSession`,
      sizeBytes,
    };
  }
  return {
    mode: 'share_link_only',
    sizeBytes,
  };
}
