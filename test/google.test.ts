import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  exchangeAuthorizationCode,
  refreshAccessToken,
} from '../src/providers/pkce.ts';
import {
  GOOGLE_ALLOWED_HOSTS,
  GOOGLE_LEAST_SCOPES,
  buildGoogleAuthUrl,
  canonicalCalendarEventPayload,
  canonicalGmailDraftPayload,
  computeWaxSealDigest,
  createGmailDraft,
  createGoogleCalendarEvent,
  fetchGoogleProfile,
  listGmailRecentMessages,
  listGoogleCalendarEvents,
  listGoogleContacts,
  queryGoogleFreeBusy,
} from '../src/providers/google.ts';
import {
  EDGE_BODY_MAX_CHARS,
  fetchAppleCalDavEventsToMemory,
  parseSyncCliArgs,
  runCloudflareOnlySync,
} from '../src/sync/edge-push.ts';
import { verifyLinkHmac } from '../worker/src/auth.ts';
import type { IdentityConfig, ImapAccount } from '../src/identity.ts';

function b64u(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64url');
}

test('PKCE exchangeAuthorizationCode includes clientSecret only when non-empty and refreshAccessToken validates origin', async () => {
  const bodies: URLSearchParams[] = [];
  const mockFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    bodies.push(new URLSearchParams(String(init?.body ?? '')));
    return new Response(
      JSON.stringify({
        access_token: `tok_${bodies.length}`,
        refresh_token: 'ref_tok_1',
        expires_in: 1800,
        scope: 'https://www.googleapis.com/auth/gmail.readonly',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  await exchangeAuthorizationCode(mockFetch, {
    tokenUrl: 'https://oauth2.googleapis.com/token',
    allowedHosts: GOOGLE_ALLOWED_HOSTS,
    clientId: 'cid-1',
    clientSecret: '',
    code: 'code-1',
    redirectUri: 'http://127.0.0.1:4444/callback',
    codeVerifier: 'v'.repeat(43),
  });
  assert.equal(bodies[0]?.has('client_secret'), false);

  await exchangeAuthorizationCode(mockFetch, {
    tokenUrl: 'https://oauth2.googleapis.com/token',
    allowedHosts: GOOGLE_ALLOWED_HOSTS,
    clientId: 'cid-1',
    clientSecret: 'sec-desktop-1',
    code: 'code-2',
    redirectUri: 'http://127.0.0.1:4444/callback',
    codeVerifier: 'v'.repeat(43),
  });
  assert.equal(bodies[1]?.get('client_secret'), 'sec-desktop-1');

  const refreshed = await refreshAccessToken(mockFetch, {
    tokenUrl: 'https://oauth2.googleapis.com/token',
    allowedHosts: GOOGLE_ALLOWED_HOSTS,
    clientId: 'cid-1',
    clientSecret: 'sec-desktop-1',
    refreshToken: 'ref_tok_1',
  });
  assert.equal(refreshed.accessToken, 'tok_3');
  assert.equal(bodies[2]?.get('grant_type'), 'refresh_token');
  assert.equal(bodies[2]?.get('refresh_token'), 'ref_tok_1');
  assert.equal(bodies[2]?.get('client_secret'), 'sec-desktop-1');

  await assert.rejects(() =>
    refreshAccessToken(mockFetch, {
      tokenUrl: 'https://evil.example.com/token',
      allowedHosts: GOOGLE_ALLOWED_HOSTS,
      clientId: 'cid-1',
      refreshToken: 'ref_tok_1',
    }),
  );
});

test('Google profile, recent messages backfill, calendar events, and People VIP contacts parse cleanly', async () => {
  const calls: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    const u = String(input);
    calls.push(u);
    if (u.endsWith('/users/me/profile')) {
      return new Response(JSON.stringify({ emailAddress: 'Owner@Example.COM', historyId: '4201', messagesTotal: 99 }));
    }
    if (u.includes('/users/me/messages?')) {
      return new Response(JSON.stringify({ messages: [{ id: 'm-1' }, { id: 'm-2' }] }));
    }
    if (u.endsWith('/users/me/messages/m-1?format=full')) {
      return new Response(
        JSON.stringify({
          id: 'm-1',
          threadId: 'th-1',
          snippet: 'Hello',
          payload: {
            headers: [
              { name: 'From', value: 'VIP Partner <vip@partner.example.org>' },
              { name: 'To', value: 'owner@example.com' },
              { name: 'Subject', value: 'Board Sync' },
              { name: 'Date', value: '2026-12-11T10:00:00Z' },
            ],
            body: { data: b64u('Let us review Q1 milestones.') },
            mimeType: 'text/plain',
          },
        }),
      );
    }
    if (u.endsWith('/users/me/messages/m-2?format=full')) {
      return new Response(
        JSON.stringify({
          id: 'm-2',
          threadId: 'th-2',
          snippet: 'Digest',
          payload: {
            headers: [
              { name: 'From', value: 'news@digest.example.org' },
              { name: 'To', value: 'owner@example.com' },
              { name: 'Subject', value: 'Weekly Digest' },
              { name: 'Date', value: '2026-12-11T09:00:00Z' },
              { name: 'List-Unsubscribe', value: '<https://digest.example.org/unsub>' },
            ],
          },
        }),
      );
    }
    if (u.includes('/calendar/v3/calendars/primary/events?')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'ev-1',
              summary: 'Product Review',
              start: { dateTime: '2026-12-12T15:00:00Z', timeZone: 'America/Denver' },
              end: { dateTime: '2026-12-12T15:30:00Z', timeZone: 'America/Denver' },
              attendees: [{ email: 'Vip@Partner.Example.org' }],
            },
            {
              id: 'ev-all-day',
              summary: 'Focus Day',
              transparency: 'transparent',
              start: { date: '2026-12-13' },
              end: { date: '2026-12-14' },
            },
          ],
        }),
      );
    }
    if (new URL(u).hostname === 'people.googleapis.com' && new URL(u).pathname === '/v1/people/me/connections') {
      return new Response(
        JSON.stringify({
          connections: [
            {
              names: [{ displayName: 'Board Chair' }],
              emailAddresses: [{ value: 'Chair@Board.Example.org', metadata: { primary: true } }],
              organizations: [{ name: 'Board Org', domain: 'sub.board.example.org' }],
              memberships: [{ contactGroupMembership: { contactGroupId: 'starred' } }],
            },
            {
              names: [{ displayName: 'Colleague' }],
              emailAddresses: [{ value: 'peer@example.com' }],
            },
            {
              names: [{ displayName: 'No Email' }],
            },
          ],
        }),
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const profile = await fetchGoogleProfile(mockFetch, 'g-tok');
  assert.equal(profile.emailAddress, 'owner@example.com');
  assert.equal(profile.historyId, '4201');

  const recent = await listGmailRecentMessages(mockFetch, 'g-tok', { maxResults: 5 });
  assert.equal(recent.length, 2);
  assert.equal(recent[0]?.bodyText, 'Let us review Q1 milestones.');
  assert.equal(recent[1]?.listUnsubscribe, '<https://digest.example.org/unsub>');

  const events = await listGoogleCalendarEvents(mockFetch, 'g-tok', '2026-12-12T00:00:00Z', '2026-12-15T00:00:00Z');
  assert.equal(events.length, 2);
  assert.equal(events[0]?.tz, 'America/Denver');
  assert.deepEqual(events[0]?.attendees, ['vip@partner.example.org']);
  assert.equal(events[1]?.busyStatus, 'free');

  const contacts = await listGoogleContacts(mockFetch, 'g-tok', 20);
  assert.equal(contacts.length, 2);
  assert.equal(contacts[0]?.email, 'chair@board.example.org');
  assert.equal(contacts[0]?.orgDomain, 'example.org');
  assert.equal(contacts[0]?.vipTier, 2);
  assert.equal(contacts[1]?.vipTier, 1);
  assert.equal(contacts[1]?.orgDomain, 'example.com');
  assert.ok(!calls.some((c) => c.includes('/messages/send')));
});

test('createGmailDraft and createGoogleCalendarEvent enforce Wax Seal SHA-256 verification before write', async () => {
  const requests: Array<{ url: string; method: string; body: string }> = [];
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') });
    if (url.endsWith('/gmail/v1/users/me/drafts')) {
      return new Response(JSON.stringify({ id: 'dr-1', message: { id: 'msg-dr-1', threadId: 'th-9' } }));
    }
    if (url.endsWith('/calendar/v3/calendars/primary/events')) {
      return new Response(JSON.stringify({ id: 'gcal-ev-1', status: 'confirmed', htmlLink: 'https://calendar.google.com/event?eid=1' }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const draftInput = {
    toAddr: 'alex@example.org',
    subject: 'Re: Contract',
    bodyText: 'Confirmed for Tuesday at 10am.',
    threadId: 'th-9',
  };
  await assert.rejects(() =>
    createGmailDraft(mockFetch, 'g-tok', { ...draftInput, sealedDigestSha256: '' }),
  );
  await assert.rejects(() =>
    createGmailDraft(mockFetch, 'g-tok', { ...draftInput, sealedDigestSha256: '0'.repeat(64) }),
  );
  assert.equal(requests.length, 0);

  const validDraftDigest = await computeWaxSealDigest(canonicalGmailDraftPayload(draftInput));
  const createdDraft = await createGmailDraft(mockFetch, 'g-tok', {
    ...draftInput,
    sealedDigestSha256: validDraftDigest,
  });
  assert.equal(createdDraft.draftId, 'dr-1');
  assert.equal(createdDraft.digestSha256, validDraftDigest);
  assert.equal(requests[0]?.url, 'https://gmail.googleapis.com/gmail/v1/users/me/drafts');
  assert.equal(requests[0]?.method, 'POST');
  assert.ok(!requests.some((r) => r.url.includes('/messages/send')));

  const eventInput = {
    title: 'Design Sync',
    startAt: '2026-12-14T16:00:00.000Z',
    endAt: '2026-12-14T16:30:00.000Z',
    attendees: ['alex@example.org'],
  };
  await assert.rejects(() =>
    createGoogleCalendarEvent(mockFetch, 'g-tok', { ...eventInput, sealedDigestSha256: 'bad-digest' }),
  );
  assert.equal(requests.length, 1);

  const validEventDigest = await computeWaxSealDigest(canonicalCalendarEventPayload(eventInput));
  const createdEvent = await createGoogleCalendarEvent(mockFetch, 'g-tok', {
    ...eventInput,
    sealedDigestSha256: validEventDigest,
  });
  assert.equal(createdEvent.eventId, 'gcal-ev-1');
  assert.equal(createdEvent.status, 'confirmed');
  assert.equal(requests[1]?.url, 'https://www.googleapis.com/calendar/v3/calendars/primary/events');
});

test('RAM-only --mode cloudflare-only feeder signs and pushes batches with 16 KB cap and zero local DB', async () => {
  const parsed = parseSyncCliArgs(['--mode', 'cloudflare-only', '--worker-url=https://spire.example.com', '--limit', '25']);
  assert.equal(parsed.mode, 'cloudflare-only');
  assert.equal(parsed.workerUrl, 'https://spire.example.com');
  assert.equal(parsed.limit, 25);

  const secret = 'hmac-test-secret';
  const pushed: Array<{ url: string; ts: string | null; sig: string | null; body: string }> = [];
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const rawBody = String(init?.body ?? '');
    pushed.push({
      url,
      ts: headers.get('x-assistwen-ts'),
      sig: headers.get('x-assistwen-sig'),
      body: rawBody,
    });
    const parsedBody = JSON.parse(rawBody) as { messages: unknown[]; events: unknown[]; contacts: unknown[] };
    return new Response(
      JSON.stringify({
        ok: true,
        syncedMessages: parsedBody.messages.length,
        syncedEvents: parsedBody.events.length,
        syncedScrolls: 0,
        syncedContacts: parsedBody.contacts.length,
      }),
    );
  }) as typeof fetch;

  const acct: ImapAccount = {
    id: 'icloud-main',
    login: 'owner@example.com',
    host: 'imap.mail.me.com',
    keychainService: 'assistwen-icloud',
    mailboxes: ['INBOX'],
  };
  const identity: IdentityConfig = {
    publicAddress: 'owner@example.com',
    protectedLogins: [],
    ownAddresses: ['owner@example.com'],
    blockedAddresses: [],
    imapAccounts: [acct],
    neverUnsubscribe: [],
    spamFlagged: [],
    coaches: {},
  };

  const hugeBody = 'x'.repeat(25_000);
  const summary = await runCloudflareOnlySync({
    accounts: [acct],
    identity,
    workerUrl: 'https://spire.example.com',
    hmacSecret: secret,
    limit: 20,
    fetchFn: mockFetch,
    readImapMessages: async () => [
      {
        messageId: '<ram-1@example.org>',
        fromAddr: 'friend@example.org',
        toAddrs: ['owner@example.com'],
        subject: 'RAM Only Check',
        date: '2026-12-12T04:00:00Z',
        folder: 'INBOX',
        isFromOwner: false,
        bodyText: hugeBody,
        senderClass: 'personal',
      },
    ],
    readCalendarEvents: async () => [
      {
        eventUid: 'cal-ram-1',
        provider: 'icloud',
        title: 'Coffee',
        startAt: '2026-12-12T17:00:00Z',
        endAt: '2026-12-12T17:30:00Z',
      },
    ],
    readContacts: async () => [
      {
        email: 'friend@example.org',
        name: 'Friend',
        orgDomain: 'example.org',
        vipTier: 1,
        provider: 'icloud',
      },
    ],
  });

  assert.equal(summary.accountsSynced, 1);
  assert.equal(summary.pushedMessages, 1);
  assert.equal(summary.pushedEvents, 1);
  assert.equal(summary.pushedContacts, 1);
  assert.equal(summary.failures, 0);
  assert.equal(pushed[0]?.url, 'https://spire.example.com/link/sync');
  assert.equal(await verifyLinkHmac(secret, pushed[0]?.sig ?? null, pushed[0]?.ts ?? null, pushed[0]?.body ?? ''), true);
  const bodyJson = JSON.parse(pushed[0]!.body) as { provider: string; messages: Array<{ bodyText: string }> };
  assert.equal(bodyJson.provider, 'icloud');
  assert.equal(bodyJson.messages[0]?.bodyText.length, EDGE_BODY_MAX_CHARS);

  const calDavFetch = (async () =>
    new Response(
      `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <response><propstat><prop><c:calendar-data>BEGIN:VCALENDAR
BEGIN:VEVENT
UID:icloud-ev-1
SUMMARY:iCloud Block
DTSTART:20261212T150000Z
DTEND:20261212T160000Z
END:VEVENT
END:VCALENDAR</c:calendar-data></prop></propstat></response>
      </multistatus>`,
    )) as typeof fetch;
  const calEvents = await fetchAppleCalDavEventsToMemory({
    calDavUrl: 'https://caldav.icloud.com/12345/calendars/home/',
    appleId: 'owner@example.com',
    appPassword: 'app-pw-value',
    startIso: '2026-12-12T00:00:00Z',
    endIso: '2026-12-13T00:00:00Z',
    fetchFn: calDavFetch,
  });
  assert.equal(calEvents.length, 1);
  assert.equal(calEvents[0]?.eventUid, 'icloud-ev-1');
  assert.equal(calEvents[0]?.provider, 'icloud');
});

test('GOOGLE_LEAST_SCOPES includes minimum calendar.freebusy and queryGoogleFreeBusy surfaces 403 and per-calendar errors (#78)', async () => {
  assert.ok(GOOGLE_LEAST_SCOPES.includes('https://www.googleapis.com/auth/calendar.freebusy'));
  assert.ok(!GOOGLE_LEAST_SCOPES.includes('https://www.googleapis.com/auth/calendar' as (typeof GOOGLE_LEAST_SCOPES)[number]));
  assert.ok(!GOOGLE_LEAST_SCOPES.includes('https://www.googleapis.com/auth/calendar.readonly' as (typeof GOOGLE_LEAST_SCOPES)[number]));

  const authUrl = new URL(
    buildGoogleAuthUrl({
      clientId: 'cid-1',
      redirectUri: 'http://127.0.0.1:4555/callback',
      state: 'st-1',
      codeChallenge: 'c'.repeat(43),
    }),
  );
  const scopes = (authUrl.searchParams.get('scope') ?? '').split(' ');
  assert.ok(scopes.includes('https://www.googleapis.com/auth/calendar.freebusy'));

  const okFetch = (async () =>
    new Response(
      JSON.stringify({
        calendars: {
          primary: { busy: [{ start: '2026-12-30T16:00:00Z', end: '2026-12-30T16:30:00Z' }] },
        },
      }),
    )) as typeof fetch;
  const busy = await queryGoogleFreeBusy(okFetch, 'tok', '2026-12-30T15:00:00Z', '2026-12-30T18:00:00Z');
  assert.deepEqual(busy, [{ start: '2026-12-30T16:00:00Z', end: '2026-12-30T16:30:00Z' }]);

  const deniedFetch = (async () => new Response('Forbidden', { status: 403 })) as typeof fetch;
  await assert.rejects(
    () => queryGoogleFreeBusy(deniedFetch, 'tok', '2026-12-30T15:00:00Z', '2026-12-30T18:00:00Z'),
    /calendar\.freebusy/,
  );

  const partialErrorFetch = (async () =>
    new Response(
      JSON.stringify({
        calendars: {
          primary: { busy: [] },
          'team@example.org': { errors: [{ domain: 'global', reason: 'notFound' }] },
        },
      }),
    )) as typeof fetch;
  await assert.rejects(
    () =>
      queryGoogleFreeBusy(partialErrorFetch, 'tok', '2026-12-30T15:00:00Z', '2026-12-30T18:00:00Z', [
        'primary',
        'team@example.org',
      ]),
    /team@example\.org: notFound/,
  );
});

test('listGmailRecentMessages skips vanished 404 messages while rethrowing 401 and 500 errors (#112)', async () => {
  const makeMsgResp = (id: string, subject: string) =>
    new Response(
      JSON.stringify({
        id,
        threadId: `th-${id}`,
        snippet: subject,
        payload: {
          headers: [
            { name: 'From', value: 'sender@example.org' },
            { name: 'To', value: 'owner@example.com' },
            { name: 'Subject', value: subject },
            { name: 'Date', value: '2026-12-30T16:00:00Z' },
          ],
        },
      }),
    );

  const fetchWith404 = (async (input: string | URL | Request) => {
    const u = String(input);
    if (u.includes('/users/me/messages?')) {
      return new Response(JSON.stringify({ messages: [{ id: 'm-1' }, { id: 'm-vanished' }, { id: 'm-3' }] }));
    }
    if (u.includes('/messages/m-1?')) return makeMsgResp('m-1', 'First');
    if (u.includes('/messages/m-vanished?')) return new Response('Not Found', { status: 404 });
    if (u.includes('/messages/m-3?')) return makeMsgResp('m-3', 'Third');
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const msgs = await listGmailRecentMessages(fetchWith404, 'tok', 5);
  assert.deepEqual(
    msgs.map((m) => m.id),
    ['m-1', 'm-3'],
  );

  for (const status of [401, 500]) {
    const fetchErr = (async (input: string | URL | Request) => {
      const u = String(input);
      if (u.includes('/users/me/messages?')) {
        return new Response(JSON.stringify({ messages: [{ id: 'm-1' }] }));
      }
      return new Response('Error', { status });
    }) as typeof fetch;
    await assert.rejects(() => listGmailRecentMessages(fetchErr, 'tok', 5), new RegExp(`HTTP ${status}`));
  }
});
