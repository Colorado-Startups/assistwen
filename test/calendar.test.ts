import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertAppleCalDavHost,
  buildAppleBasicAuthHeader,
  buildCalDavReportXml,
  mapAppleImapEnvelope,
  parseIcsEvents,
} from '../src/providers/apple.ts';
import {
  DEFAULT_FOCUS_CHARTER,
  buildEventProposalFromThread,
  computeMeetingLoad,
  suggestThreeSlots,
} from '../src/calendar/chrono.ts';

test('Apple CalDAV adapter builds valid XML REPORT, parses folded VEVENTs, and enforces iCloud HTTPS host', () => {
  assert.doesNotThrow(() => assertAppleCalDavHost('https://caldav.icloud.com/12345/calendars/'));
  assert.throws(() => assertAppleCalDavHost('https://evil.example.com/cal'));

  const auth = buildAppleBasicAuthHeader('owner@example.com', 'abcd-efgh-ijkl-mnop');
  assert.match(auth, /^Basic /);

  const xml = buildCalDavReportXml('2026-12-10T15:00:00Z', '2026-12-10T23:00:00Z');
  assert.match(xml, /<c:time-range start="20261210T150000Z" end="20261210T230000Z"\/>/);

  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:ev-apple-1',
    'SUMMARY:Product\\, Review',
    '  And Sync',
    'DTSTART;TZID=America/Denver:20261210T160000',
    'DTEND;TZID=America/Denver:20261210T170000',
    'TRANSP:OPAQUE',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:ev-apple-free',
    'SUMMARY:Reminder',
    'DTSTART:20261210T180000Z',
    'DTEND:20261210T183000Z',
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const parsed = parseIcsEvents(ics);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.summary, 'Product, Review And Sync');
  assert.equal(parsed[0]?.tz, 'America/Denver');
  assert.equal(parsed[0]?.busyStatus, 'busy');
  assert.equal(parsed[1]?.busyStatus, 'free');

  const msg = mapAppleImapEnvelope({
    accountId: 'icloud-main',
    messageId: '<ic-1@example.com>',
    fromAddr: 'Alex@Example.COM',
    toAddrs: ['Owner@Example.ORG'],
    subject: ' iCloud Note ',
    dateIso: '2026-12-10T16:00:00Z',
    folder: 'INBOX',
    bodyText: 'Plain text only',
  });
  assert.equal(msg.fromAddr, 'alex@example.com');
});

test('Chrono engine computes 70% meeting cap, suggests 3 conflict-free slots, and inherits thread context', () => {
  const busyDay = [
    { startAt: '2026-12-10T15:00:00Z', endAt: '2026-12-10T18:00:00Z', busyStatus: 'busy' },
    { startAt: '2026-12-10T18:30:00Z', endAt: '2026-12-10T21:30:00Z', busyStatus: 'busy' },
  ];
  const load = computeMeetingLoad(busyDay, '2026-12-10', DEFAULT_FOCUS_CHARTER);
  assert.equal(load.busyMinutes, 360);
  assert.equal(load.workMinutes, 480);
  assert.equal(load.loadRatio, 0.75);
  assert.equal(load.overCapWarning, true);

  const slots = suggestThreeSlots(
    [{ startAt: '2026-12-10T16:00:00Z', endAt: '2026-12-10T17:00:00Z', busyStatus: 'busy' }],
    '2026-12-10T15:00:00Z',
    '2026-12-10T22:00:00Z',
    30,
    DEFAULT_FOCUS_CHARTER,
  );
  assert.equal(slots.length, 3);
  for (const s of slots) {
    // Respects 15-minute buffer before 16:00 and after 17:00
    assert.ok(s.endAt <= '2026-12-10T15:45:00Z' || s.startAt >= '2026-12-10T17:15:00Z');
  }

  const proposal = buildEventProposalFromThread({
    subject: 'Re: Fwd: Q4 Budget Review',
    fromAddr: 'finance@example.org',
    extraAttendees: ['legal@example.org'],
    ownerAddr: 'owner@example.com',
    slot: slots[0]!,
    existingDayEvents: busyDay,
  });
  assert.equal(proposal.title, 'Q4 Budget Review');
  assert.equal(proposal.requiresApproval, true);
  assert.equal(proposal.overCapWarning, true);
  assert.equal(proposal.attendees.length, 3);
});
