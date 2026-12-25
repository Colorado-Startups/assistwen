import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertAllowedOrigin,
  computePkceChallenge,
  createPkcePair,
  exchangeAuthorizationCode,
} from '../src/providers/pkce.ts';
import {
  GOOGLE_ALLOWED_HOSTS,
  buildGmailDraftProposal,
  buildGoogleAuthUrl,
  listGmailHistory,
  listGoogleDriveScrolls,
  parseGmailMessage,
  queryGoogleFreeBusy,
} from '../src/providers/google.ts';
import {
  GRAPH_INLINE_ATTACHMENT_LIMIT,
  GRAPH_UPLOAD_SESSION_LIMIT,
  buildGraphAttachmentPlan,
  buildMicrosoftAuthUrl,
  fetchGraphCalendarView,
  fetchGraphInboxDelta,
} from '../src/providers/microsoft.ts';

function b64u(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64url');
}

test('PKCE computes RFC 7636 S256 vector and exchanges code over HTTPS allowlist', async () => {
  const challenge = await computePkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
  assert.equal(challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');

  const pair = await createPkcePair();
  assert.equal(pair.method, 'S256');
  assert.ok(pair.verifier.length >= 43);

  assert.throws(() => assertAllowedOrigin('https://evil.example.com/token', GOOGLE_ALLOWED_HOSTS));
  assert.throws(() => assertAllowedOrigin('http://oauth2.googleapis.com/token', GOOGLE_ALLOWED_HOSTS));

  const mockFetch = (async () =>
    new Response(JSON.stringify({ access_token: 'tok_mock', expires_in: 3600, scope: 'gmail.readonly' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;

  const tok = await exchangeAuthorizationCode(mockFetch, {
    tokenUrl: 'https://oauth2.googleapis.com/token',
    allowedHosts: GOOGLE_ALLOWED_HOSTS,
    clientId: 'demo-client',
    code: 'auth-code',
    redirectUri: 'http://127.0.0.1:4444/callback',
    codeVerifier: pair.verifier,
  });
  assert.equal(tok.accessToken, 'tok_mock');
});

test('Google adapter parses plain-text messages, Drive scrolls, Calendar freeBusy, and drafts without auto-send', async () => {
  const authUrl = buildGoogleAuthUrl({
    clientId: 'demo-client',
    redirectUri: 'http://127.0.0.1:4444/callback',
    state: 'st1',
    codeChallenge: 'ch1',
  });
  assert.match(authUrl, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
  assert.match(authUrl, /code_challenge_method=S256/);

  const parsed = parseGmailMessage({
    id: 'gm-1',
    threadId: 'th-1',
    snippet: 'Preview',
    payload: {
      headers: [
        { name: 'From', value: 'alex@example.org' },
        { name: 'To', value: 'owner@example.com, team@example.com' },
        { name: 'Subject', value: 'Q4 Contract' },
        { name: 'Date', value: '2026-12-10T15:00:00Z' },
        { name: 'List-Unsubscribe', value: '<https://lists.example.org/unsub>' },
      ],
      parts: [
        { mimeType: 'text/plain', body: { data: b64u('Please review the attached roadmap.') } },
        { mimeType: 'text/html', body: { data: b64u('<p>Ignored HTML</p>') } },
        { mimeType: 'application/pdf', filename: 'Q4-Roadmap.pdf' },
      ],
    },
  });
  assert.equal(parsed.bodyText, 'Please review the attached roadmap.');
  assert.doesNotMatch(parsed.bodyText, /Ignored HTML/);
  assert.deepEqual(parsed.attachmentNames, ['Q4-Roadmap.pdf']);
  assert.equal(parsed.toAddrs.length, 2);

  const calls: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    const u = String(input);
    calls.push(u);
    if (u.includes('/history')) {
      return new Response(JSON.stringify({ historyId: '999', history: [{ messagesAdded: [{ message: { id: 'gm-2' } }] }] }));
    }
    if (u.includes('/freeBusy')) {
      return new Response(JSON.stringify({ calendars: { primary: { busy: [{ start: '2026-12-10T16:00:00Z', end: '2026-12-10T17:00:00Z' }] } } }));
    }
    return new Response(JSON.stringify({
      files: [{ id: 'f1', name: 'Budget.xlsx', mimeType: 'application/vnd.ms-excel', size: '1024', modifiedTime: '2026-12-10T12:00:00Z', shared: true }],
    }));
  }) as typeof fetch;

  const hist = await listGmailHistory(mockFetch, 'tok', '900');
  assert.deepEqual(hist.messageIds, ['gm-2']);
  const busy = await queryGoogleFreeBusy(mockFetch, 'tok', '2026-12-10T15:00:00Z', '2026-12-10T20:00:00Z');
  assert.equal(busy.length, 1);
  const scrolls = await listGoogleDriveScrolls(mockFetch, 'tok');
  assert.equal(scrolls[0]?.sharedExternal, true);
  assert.ok(!calls.some((u) => u.includes('/messages/send')));

  const draft = buildGmailDraftProposal({ toAddr: 'alex@example.org\r\nBcc: evil@example.net', subject: 'Re: Q4', bodyText: 'Looks good.' });
  assert.equal(draft.endpoint, 'https://gmail.googleapis.com/gmail/v1/users/me/drafts');
  assert.doesNotMatch(draft.headers.To, /[\r\n]/);
});

test('Microsoft Graph adapter supports paginated /delta, origin guards, calendarView, and 3MB vs 150MB attachment branching', async () => {
  const auth = buildMicrosoftAuthUrl({
    clientId: 'ms-client',
    redirectUri: 'http://127.0.0.1:4445/callback',
    state: 'ms1',
    codeChallenge: 'ch2',
  });
  assert.match(auth, /^https:\/\/login\.microsoftonline\.com\/common\/oauth2\/v2\.0\/authorize/);

  const goodFetch = (async (input: string | URL | Request) => {
    const u = String(input);
    if (u.includes('page=2')) {
      return new Response(JSON.stringify({
        value: [{ id: 'm2', conversationId: 'cv2', from: { emailAddress: { address: 'b@example.com' } }, subject: 'Page 2' }],
        '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=final',
      }));
    }
    if (u.includes('/delta')) {
      return new Response(JSON.stringify({
        value: [{ id: 'm1', conversationId: 'cv1', from: { emailAddress: { address: 'a@example.com' } }, subject: 'Page 1' }],
        '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?page=2',
      }));
    }
    return new Response(JSON.stringify({
      value: [{ id: 'cal-1', subject: 'Sprint Planning', showAs: 'busy', start: { dateTime: '2026-12-10T17:00:00Z', timeZone: 'UTC' }, end: { dateTime: '2026-12-10T17:30:00Z', timeZone: 'UTC' } }],
    }));
  }) as typeof fetch;

  const delta = await fetchGraphInboxDelta(goodFetch, 'ms-tok');
  assert.equal(delta.messages.length, 2);
  assert.match(delta.deltaLink!, /deltatoken=final/);

  // Bounded maxMessages stops pagination and returns nextLink checkpoint
  const capped = await fetchGraphInboxDelta(goodFetch, 'ms-tok', undefined, 1);
  assert.equal(capped.messages.length, 1);
  assert.equal(capped.deltaLink, 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?page=2');

  // @removed items are marked removed=true instead of blank active messages
  const removedFetch = (async () =>
    new Response(JSON.stringify({
      value: [{ id: 'm-del-1', '@removed': { reason: 'deleted' } }],
      '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=after-del',
    }))) as typeof fetch;
  const removedDelta = await fetchGraphInboxDelta(removedFetch, 'ms-tok');
  assert.equal(removedDelta.messages[0]?.id, 'm-del-1');
  assert.equal(removedDelta.messages[0]?.removed, true);

  // Reject spoofed nextLink targeting non-Graph host
  const spoofFetch = (async () =>
    new Response(JSON.stringify({
      value: [],
      '@odata.nextLink': 'https://evil.example.org/steal-bearer',
    }))) as typeof fetch;
  await assert.rejects(() => fetchGraphInboxDelta(spoofFetch, 'ms-tok'));

  const cal = await fetchGraphCalendarView(goodFetch, 'ms-tok', '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z');
  assert.equal(cal.truncated, false);
  assert.equal(cal.events[0]?.subject, 'Sprint Planning');

  assert.equal(buildGraphAttachmentPlan('msg-1', GRAPH_INLINE_ATTACHMENT_LIMIT).mode, 'inline_file_attachment');
  assert.equal(buildGraphAttachmentPlan('msg-1', GRAPH_INLINE_ATTACHMENT_LIMIT + 1).mode, 'create_upload_session');
  assert.equal(buildGraphAttachmentPlan('msg-1', GRAPH_UPLOAD_SESSION_LIMIT + 1).mode, 'share_link_only');
});

test('listGmailHistory consumes all pages, preserves params, deduplicates IDs, and fails closed on page errors or cycles', async () => {
  const seenUrls: URL[] = [];
  const twoPageFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    seenUrls.push(u);
    if (!u.searchParams.has('pageToken')) {
      return new Response(
        JSON.stringify({
          historyId: '300',
          nextPageToken: 'second',
          history: [{ messagesAdded: [{ message: { id: 'A' } }, { message: { id: 'dup' } }] }],
        }),
      );
    }
    return new Response(
      JSON.stringify({
        historyId: '305',
        history: [{ messagesAdded: [{ message: { id: 'dup' } }, { message: { id: 'B' } }] }],
      }),
    );
  }) as typeof fetch;

  const res = await listGmailHistory(twoPageFetch, 'tok', '250');
  assert.equal(seenUrls.length, 2);
  for (const u of seenUrls) {
    assert.equal(u.searchParams.get('startHistoryId'), '250');
    assert.equal(u.searchParams.get('historyTypes'), 'messageAdded');
  }
  assert.equal(seenUrls[0]?.searchParams.get('pageToken'), null);
  assert.equal(seenUrls[1]?.searchParams.get('pageToken'), 'second');
  assert.deepEqual(res.messageIds, ['A', 'dup', 'B']);
  assert.equal(res.nextHistoryId, '305');

  // Regressing numeric historyId on page 2 must not move cursor backward.
  const regressFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    if (!u.searchParams.has('pageToken')) {
      return new Response(JSON.stringify({ historyId: '310', nextPageToken: 'p2', history: [{ messagesAdded: [{ message: { id: 'A' } }] }] }));
    }
    return new Response(JSON.stringify({ historyId: '305', history: [{ messagesAdded: [{ message: { id: 'B' } }] }] }));
  }) as typeof fetch;
  const regressRes = await listGmailHistory(regressFetch, 'tok', '250');
  assert.equal(regressRes.nextHistoryId, '310');

  // Later-page failure throws instead of returning a partial cursor.
  const failPage2Fetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    if (!u.searchParams.has('pageToken')) {
      return new Response(JSON.stringify({ historyId: '300', nextPageToken: 'second', history: [{ messagesAdded: [{ message: { id: 'A' } }] }] }));
    }
    return new Response('Service Unavailable', { status: 503 });
  }) as typeof fetch;
  await assert.rejects(() => listGmailHistory(failPage2Fetch, 'tok', '250'), /HTTP 503/);

  // Cyclic nextPageToken throws cleanly.
  const cycleFetch = (async () =>
    new Response(JSON.stringify({ historyId: '300', nextPageToken: 'loop', history: [] }))) as typeof fetch;
  await assert.rejects(() => listGmailHistory(cycleFetch, 'tok', '250'), /loop/i);

  // Whitespace-only nextPageToken fails closed instead of silently advancing the cursor.
  const blankTokenFetch = (async () =>
    new Response(JSON.stringify({ historyId: '300', nextPageToken: '   ', history: [] }))) as typeof fetch;
  await assert.rejects(() => listGmailHistory(blankTokenFetch, 'tok', '250'), /nextPageToken/i);

  // Non-numeric historyId does not overwrite a numeric checkpoint.
  const nonNumericFetch = (async () =>
    new Response(JSON.stringify({ historyId: 'not-a-number', history: [] }))) as typeof fetch;
  const nonNumericRes = await listGmailHistory(nonNumericFetch, 'tok', '250');
  assert.equal(nonNumericRes.nextHistoryId, '250');
});

test('fetchGraphCalendarView sends Prefer UTC, normalizes non-UTC timezones, paginates @odata.nextLink, and reports truncation', async () => {
  const seen: Array<{ url: URL; prefer: string | null }> = [];
  const makeEvent = (n: number, start: { dateTime: string; timeZone: string }, end: { dateTime: string; timeZone: string }) => ({
    id: `ev-${n}`,
    subject: `Meeting ${n}`,
    showAs: 'busy',
    start,
    end,
  });

  const pagedFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const prefer = new Headers(init?.headers).get('Prefer');
    seen.push({ url, prefer });
    if (!url.searchParams.has('$skip')) {
      return new Response(
        JSON.stringify({
          value: Array.from({ length: 10 }, (_, idx) =>
            idx === 0
              ? makeEvent(1, { dateTime: '2026-12-10T17:00:00.0000000', timeZone: 'UTC' }, { dateTime: '2026-12-10T18:00:00.0000000', timeZone: 'UTC' })
              : idx === 1
                ? makeEvent(2, { dateTime: '2026-12-10T10:00:00.0000000', timeZone: 'America/Denver' }, { dateTime: '2026-12-10T11:00:00.0000000', timeZone: 'America/Denver' })
                : idx === 2
                  ? makeEvent(3, { dateTime: '2026-07-10T10:00:00', timeZone: 'America/Denver' }, { dateTime: '2026-07-10T11:00:00', timeZone: 'America/Denver' })
                  : idx === 3
                    ? makeEvent(4, { dateTime: '2026-12-10T10:00:00.0000000', timeZone: 'Mountain Standard Time' }, { dateTime: '2026-12-10T11:00:00.0000000', timeZone: 'Mountain Standard Time' })
                    : makeEvent(idx + 1, { dateTime: '2026-12-10T12:00:00.0000000', timeZone: 'UTC' }, { dateTime: '2026-12-10T12:30:00.0000000', timeZone: 'UTC' }),
          ),
          '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=10',
        }),
      );
    }
    return new Response(
      JSON.stringify({
        value: Array.from({ length: 5 }, (_, idx) =>
          makeEvent(11 + idx, { dateTime: '2026-12-11T15:00:00.0000000', timeZone: 'UTC' }, { dateTime: '2026-12-11T15:30:00.0000000', timeZone: 'UTC' }),
        ),
      }),
    );
  }) as typeof fetch;

  const res = await fetchGraphCalendarView(pagedFetch, 'ms-tok', '2026-12-10T00:00:00Z', '2026-12-17T00:00:00Z');
  assert.equal(seen.length, 2);
  assert.equal(seen[0]?.url.searchParams.get('$top'), '100');
  assert.equal(seen[0]?.prefer, 'outlook.timezone="UTC"');
  assert.equal(seen[1]?.prefer, 'outlook.timezone="UTC"');
  assert.equal(res.truncated, false);
  assert.equal(res.events.length, 15);
  assert.equal(res.events[0]?.startAt, '2026-12-10T17:00:00.000Z');
  assert.equal(res.events[1]?.startAt, '2026-12-10T17:00:00.000Z');
  assert.equal(res.events[2]?.startAt, '2026-07-10T16:00:00.000Z');
  assert.equal(res.events[3]?.startAt, '2026-12-10T17:00:00.000Z');

  // Hitting maxPages with remaining @odata.nextLink marks truncated = true.
  let pageCount = 0;
  const pageCapFetch = (async () => {
    pageCount += 1;
    return new Response(
      JSON.stringify({
        value: [makeEvent(pageCount, { dateTime: '2026-12-10T17:00:00Z', timeZone: 'UTC' }, { dateTime: '2026-12-10T18:00:00Z', timeZone: 'UTC' })],
        '@odata.nextLink': `https://graph.microsoft.com/v1.0/me/calendarView?$skip=${pageCount}`,
      }),
    );
  }) as typeof fetch;
  const pageCapped = await fetchGraphCalendarView(pageCapFetch, 'ms-tok', '2026-12-10T00:00:00Z', '2026-12-17T00:00:00Z', { maxPages: 2 });
  assert.equal(pageCapped.truncated, true);
  assert.equal(pageCapped.events.length, 2);

  // Hitting maxEvents marks truncated = true.
  const eventCapped = await fetchGraphCalendarView(pagedFetch, 'ms-tok', '2026-12-10T00:00:00Z', '2026-12-17T00:00:00Z', { maxEvents: 5 });
  assert.equal(eventCapped.truncated, true);
  assert.equal(eventCapped.events.length, 5);

  // Spoofed, blank, and cyclic @odata.nextLink values fail closed.
  const spoofNext = (async () =>
    new Response(JSON.stringify({ value: [], '@odata.nextLink': 'https://evil.example.org/calendarView' }))) as typeof fetch;
  await assert.rejects(() => fetchGraphCalendarView(spoofNext, 'ms-tok', '2026-12-10T00:00:00Z', '2026-12-17T00:00:00Z'));

  const blankNext = (async () =>
    new Response(JSON.stringify({ value: [], '@odata.nextLink': '   ' }))) as typeof fetch;
  await assert.rejects(() => fetchGraphCalendarView(blankNext, 'ms-tok', '2026-12-10T00:00:00Z', '2026-12-17T00:00:00Z'), /blank/i);

  const cycleNext = (async () =>
    new Response(JSON.stringify({ value: [], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=loop' }))) as typeof fetch;
  await assert.rejects(() => fetchGraphCalendarView(cycleNext, 'ms-tok', '2026-12-10T00:00:00Z', '2026-12-17T00:00:00Z'), /loop/i);
});
