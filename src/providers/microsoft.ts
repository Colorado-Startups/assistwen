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
      headers: {
        authorization: `Bearer ${bearer}`,
        Prefer: `odata.maxpagesize=${pageSize}`,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Microsoft Graph delta failed (HTTP ${res.status})`);
    const body = (await res.json()) as {
      value?: Array<{
        id?: string;
        conversationId?: string;
        from?: { emailAddress?: { address?: string } };
        toRecipients?: Array<{ emailAddress?: { address?: string } }>;
        subject?: string;
        receivedDateTime?: string;
        bodyPreview?: string;
        hasAttachments?: boolean;
        '@removed'?: unknown;
      }>;
      '@odata.nextLink'?: string;
      '@odata.deltaLink'?: string;
    };
    for (const item of body.value ?? []) {
      const isRemoved = item['@removed'] !== undefined && item['@removed'] !== null;
      if (isRemoved) {
        messages.push({
          id: item.id ?? '',
          conversationId: item.conversationId ?? '',
          fromAddr: '',
          toAddrs: [],
          subject: '',
          receivedDateTime: item.receivedDateTime ?? new Date(0).toISOString(),
          bodyPreview: '',
          hasAttachments: false,
          removed: true,
        });
      } else {
        messages.push({
          id: item.id ?? '',
          conversationId: item.conversationId ?? '',
          fromAddr: item.from?.emailAddress?.address ?? '',
          toAddrs: (item.toRecipients ?? [])
            .map((r) => r.emailAddress?.address ?? '')
            .filter(Boolean),
          subject: item.subject ?? '',
          receivedDateTime: item.receivedDateTime ?? new Date(0).toISOString(),
          bodyPreview: item.bodyPreview ?? '',
          hasAttachments: Boolean(item.hasAttachments),
        });
      }
    }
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

/** Reads Microsoft Graph `me/calendarView` windows into normalized calendar busy slots. */
export async function fetchGraphCalendarView(
  fetchFn: typeof fetch,
  bearer: string,
  startIso: string,
  endIso: string,
): Promise<GraphCalendarSlot[]> {
  const endpoint = `https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=${encodeURIComponent(startIso)}&endDateTime=${encodeURIComponent(endIso)}&$select=id,subject,start,end,showAs`;
  assertAllowedOrigin(endpoint, MS_ALLOWED_HOSTS);
  const res = await fetchFn(endpoint, {
    headers: { authorization: `Bearer ${bearer}` },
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
  };
  return (json.value ?? []).map((ev) => ({
    uid: ev.id ?? '',
    subject: ev.subject ?? 'Busy',
    startAt: ev.start?.dateTime ?? startIso,
    endAt: ev.end?.dateTime ?? endIso,
    tz: ev.start?.timeZone ?? 'UTC',
    busyStatus: ev.showAs ?? 'busy',
  }));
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
