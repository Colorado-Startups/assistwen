// SPDX-License-Identifier: Apache-2.0
// Google Workspace portable REST adapter (Gmail, Calendar v3, Drive v3 metadata compass).
// Designed for $0 CASA-exempt local-first desktop sync via BYO / Internal OAuth PKCE client.
// Never sends messages or deletes mail directly: produces draft and slot proposals only.

import { assertAllowedOrigin } from './pkce.ts';

export const GOOGLE_ALLOWED_HOSTS = [
  'accounts.google.com',
  'oauth2.googleapis.com',
  'gmail.googleapis.com',
  'www.googleapis.com',
] as const;

export const GOOGLE_LEAST_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
] as const;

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
}

export interface GoogleCalendarBusyWindow {
  readonly start: string;
  readonly end: string;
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

/** Fetches incremental Gmail history IDs starting from `startHistoryId`. */
export async function listGmailHistory(
  fetchFn: typeof fetch,
  bearer: string,
  startHistoryId: string,
): Promise<{ readonly messageIds: string[]; readonly nextHistoryId: string }> {
  const endpoint = `https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=${encodeURIComponent(startHistoryId)}&historyTypes=messageAdded`;
  assertAllowedOrigin(endpoint, GOOGLE_ALLOWED_HOSTS);
  const res = await fetchFn(endpoint, { headers: { authorization: `Bearer ${bearer}` } });
  if (!res.ok) throw new Error(`Gmail history failed (HTTP ${res.status})`);
  const data = (await res.json()) as {
    historyId?: string;
    history?: Array<{ messagesAdded?: Array<{ message?: { id?: string } }> }>;
  };
  const ids = new Set<string>();
  for (const h of data.history ?? []) {
    for (const m of h.messagesAdded ?? []) {
      if (m.message?.id) ids.add(m.message.id);
    }
  }
  return {
    messageIds: [...ids],
    nextHistoryId: data.historyId ?? startHistoryId,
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
  };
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
  assertAllowedOrigin(endpoint, GOOGLE_ALLOWED_HOSTS);
  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${bearer}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      timeMin,
      timeMax,
      items: calendarIds.map((id) => ({ id })),
    }),
  });
  if (!res.ok) throw new Error(`Google Calendar freeBusy failed (HTTP ${res.status})`);
  const json = (await res.json()) as {
    calendars?: Record<string, { busy?: Array<{ start?: string; end?: string }> }>;
  };
  const busy: GoogleCalendarBusyWindow[] = [];
  for (const cal of Object.values(json.calendars ?? {})) {
    for (const slot of cal.busy ?? []) {
      if (slot.start && slot.end) busy.push({ start: slot.start, end: slot.end });
    }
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
  assertAllowedOrigin(endpoint, GOOGLE_ALLOWED_HOSTS);
  const res = await fetchFn(endpoint, { headers: { authorization: `Bearer ${bearer}` } });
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
