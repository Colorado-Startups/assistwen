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

test('Apple CalDAV adapter resolves TZID winter/summer DST to UTC, ignores nested VALARM, and enforces iCloud HTTPS', () => {
  assert.doesNotThrow(() => assertAppleCalDavHost('https://caldav.icloud.com/12345/calendars/'));
  assert.throws(() => assertAppleCalDavHost('https://evil.example.com/cal'));

  const auth = buildAppleBasicAuthHeader('owner@example.com', 'abcd-efgh-ijkl-mnop');
  assert.match(auth, /^Basic /);

  const xml = buildCalDavReportXml('2026-12-10T15:00:00Z', '2026-12-10T23:00:00Z');
  assert.match(xml, /<c:time-range start="20261210T150000Z" end="20261210T230000Z"\/>/);

  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:ev-apple-winter',
    'SUMMARY:Product\\, Review',
    '  And Sync',
    'DTSTART;TZID="America/Denver":20261210T160000',
    'DTEND;TZID=America/Denver:20261210T170000',
    'TRANSP:OPAQUE',
    'BEGIN:VALARM',
    'SUMMARY:Alarm Noise Should Not Overwrite',
    'DTSTART:20261210T010000Z',
    'END:VALARM',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:ev-apple-summer',
    'SUMMARY:July MDT Check',
    'DTSTART;TZID=America/Denver:20260710T160000',
    'DTEND;TZID=America/Denver:20260710T170000',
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
  assert.equal(parsed.length, 3);
  // Dec 10 in America/Denver is MST (UTC-7): 16:00 local == 23:00Z
  assert.equal(parsed[0]?.summary, 'Product, Review And Sync');
  assert.equal(parsed[0]?.tz, 'America/Denver');
  assert.equal(parsed[0]?.startAt, '2026-12-10T23:00:00.000Z');
  assert.equal(parsed[0]?.endAt, '2026-12-11T00:00:00.000Z');
  assert.equal(parsed[0]?.busyStatus, 'busy');

  // Jul 10 in America/Denver is MDT (UTC-6): 16:00 local == 22:00Z
  assert.equal(parsed[1]?.startAt, '2026-07-10T22:00:00.000Z');
  assert.equal(parsed[1]?.endAt, '2026-07-10T23:00:00.000Z');
  assert.equal(parsed[2]?.busyStatus, 'free');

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

test('Chrono merges overlapping multi-calendar load, avoids FocusBlocks across multi-day windows, and enforces >=70% cap', () => {
  // Concurrent overlapping events (15:00-17:00 and 16:00-18:00) collapse to 180m rather than double-counting 240m
  const overlapping = [
    { startAt: '2026-12-10T15:00:00Z', endAt: '2026-12-10T17:00:00Z', busyStatus: 'busy' },
    { startAt: '2026-12-10T16:00:00Z', endAt: '2026-12-10T18:00:00Z', busyStatus: 'busy' },
  ];
  const mergedLoad = computeMeetingLoad(overlapping, '2026-12-10', DEFAULT_FOCUS_CHARTER);
  assert.equal(mergedLoad.busyMinutes, 180);
  assert.equal(mergedLoad.overCapWarning, false);

  // Over 72h+ multi-day window, non-focus slots on later days must outrank day-1 15:00 FocusBlock
  const blockedDay1Afternoons = [
    { startAt: '2026-12-10T16:00:00Z', endAt: '2026-12-10T23:00:00Z', busyStatus: 'busy' },
  ];
  const slots = suggestThreeSlots(
    blockedDay1Afternoons,
    '2026-12-10T15:00:00Z',
    '2026-12-13T23:00:00Z',
    30,
    DEFAULT_FOCUS_CHARTER,
  );
  assert.equal(slots.length, 3);
  for (const s of slots) {
    assert.ok(!s.startAt.startsWith('2026-12-10T15:'), `expected FocusBlock avoided, got ${s.startAt}`);
  }

  // Exact 70% boundary warning check (306m busy + 30m slot = 336m / 480m == 0.70 -> warns)
  const nearCap = [
    { startAt: '2026-12-10T15:00:00Z', endAt: '2026-12-10T20:06:00Z', busyStatus: 'busy' },
  ];
  const boundaryProposal = buildEventProposalFromThread({
    subject: 'Re: Fwd: Q4 Budget Review',
    fromAddr: 'finance@example.org',
    extraAttendees: ['legal@example.org'],
    ownerAddr: 'owner@example.com',
    slot: {
      id: 'slot-boundary',
      startAt: '2026-12-10T21:00:00Z',
      endAt: '2026-12-10T21:30:00Z',
      label: '2026-12-10 21:00 UTC',
      tzLabel: 'UTC',
      score: 900,
    },
    existingDayEvents: nearCap,
  });
  assert.equal(boundaryProposal.title, 'Q4 Budget Review');
  assert.equal(boundaryProposal.requiresApproval, true);
  assert.equal(boundaryProposal.overCapWarning, true);
  assert.equal(boundaryProposal.attendees.length, 3);
});
