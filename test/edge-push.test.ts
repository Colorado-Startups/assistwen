import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppleCalDavReader, isAppleHost } from '../src/sync/edge-push.ts';
import type { ImapAccount } from '../src/identity.ts';

test('isAppleHost enforces exact icloud.com and me.com suffix matching', () => {
  assert.equal(isAppleHost('icloud.com'), true);
  assert.equal(isAppleHost('imap.mail.icloud.com'), true);
  assert.equal(isAppleHost('me.com.'), true);
  assert.equal(isAppleHost('imap.mail.me.com'), true);

  assert.equal(isAppleHost('evil-icloud.com'), false);
  assert.equal(isAppleHost('icloud.com.attacker.example.org'), false);
  assert.equal(isAppleHost('notme.com'), false);
  assert.equal(isAppleHost('imap.gmail.com'), false);
});

test('createAppleCalDavReader never sends non-Apple account credentials to Apple CalDAV', async () => {
  let passwordCalls = 0;
  let fetchCalls = 0;

  const reader = createAppleCalDavReader({
    calDavUrl: 'https://caldav.icloud.com/12345/calendars/home/',
    getPassword: async () => {
      passwordCalls += 1;
      return 'app-pw-value';
    },
    fetchFn: (async () => {
      fetchCalls += 1;
      return new Response(
        `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
          <response><propstat><prop><c:calendar-data>BEGIN:VCALENDAR
BEGIN:VEVENT
UID:apple-ev-1
SUMMARY:Apple Event
DTSTART:20261212T150000Z
DTEND:20261212T160000Z
END:VEVENT
END:VCALENDAR</c:calendar-data></prop></propstat></response>
        </multistatus>`,
      );
    }) as typeof fetch,
  });

  const gmailAcct: ImapAccount = {
    id: 'gmail-main',
    login: 'owner@example.com',
    host: 'imap.gmail.com',
    keychainService: 'assistwen-gmail',
    mailboxes: ['INBOX'],
  };
  const spoofAcct: ImapAccount = {
    id: 'spoof-main',
    login: 'owner@example.com',
    host: 'evil-icloud.com',
    keychainService: 'assistwen-spoof',
    mailboxes: ['INBOX'],
  };
  const appleAcct: ImapAccount = {
    id: 'icloud-main',
    login: 'owner@example.com',
    host: 'imap.mail.me.com',
    keychainService: 'assistwen-icloud',
    mailboxes: ['INBOX'],
  };

  assert.deepEqual(await reader(gmailAcct), []);
  assert.deepEqual(await reader(spoofAcct), []);
  assert.equal(passwordCalls, 0);
  assert.equal(fetchCalls, 0);

  const appleEvents = await reader(appleAcct);
  assert.equal(passwordCalls, 1);
  assert.equal(fetchCalls, 1);
  assert.equal(appleEvents.length, 1);
  assert.equal(appleEvents[0]?.eventUid, 'apple-ev-1');
});
