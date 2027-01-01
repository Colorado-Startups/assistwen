import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CALENDAR_SYSTEM,
  formatDualDate,
  toHoloceneEarth,
} from '../src/calendar/holocene-earth.ts';
import { DEFAULT_FOCUS_CHARTER, suggestThreeSlots } from '../src/calendar/chrono.ts';

test('Holocene Earth Calendar v2 anchors Pure Kepler Wave, UTC cardinals, and leap year 11727', () => {
  assert.equal(DEFAULT_CALENDAR_SYSTEM, 'holocene');

  const prevEnd = toHoloceneEarth('2026-03-19');
  assert.equal(prevEnd.formattedFull, 'New, Dodena 30, 11725');
  assert.equal(prevEnd.monthLength, 30);

  const nq = toHoloceneEarth('2026-03-20');
  assert.equal(nq.holoceneYear, 11726);
  assert.equal(nq.quarterName, 'Q1 Northward');
  assert.equal(nq.monthName, 'Monena');
  assert.equal(nq.monthLength, 30);
  assert.equal(nq.dayInMonth, 1);
  assert.equal(nq.lunarDayLabel, 'Seed 1');
  assert.equal(nq.isCardinal, true);

  const ns = toHoloceneEarth('2026-06-20');
  assert.equal(ns.monthName, 'Tetrena');
  assert.equal(ns.monthLength, 32);
  assert.equal(ns.dayInMonth, 1);
  assert.equal(ns.lunarDayLabel, 'Seed 5');

  const t32 = toHoloceneEarth('2026-07-21');
  assert.equal(t32.monthName, 'Tetrena');
  assert.equal(t32.dayInMonth, 32);
  assert.equal(t32.lunarDayLabel, 'First');

  const se = toHoloceneEarth('2026-09-22');
  assert.equal(se.monthName, 'Heptena');
  assert.equal(se.dayInMonth, 1);
  assert.equal(se.lunarDayLabel, 'Glow 4');

  const ss = toHoloceneEarth('2026-12-21');
  assert.equal(ss.monthName, 'Decena');
  assert.equal(ss.monthLength, 29);
  assert.equal(ss.dayInMonth, 1);
  assert.equal(ss.lunarDayLabel, 'Glow 4');

  const dec31 = toHoloceneEarth('2026-12-31');
  assert.equal(dec31.formattedFull, 'Still 1, Decena 11, 11726');
  assert.equal(dec31.romanLabel, 'Dec 31, 2026');

  const dual = formatDualDate('2026-12-31');
  assert.equal(dual.primary, 'Still 1, Decena 11, 11726');
  assert.equal(dual.secondary, 'Dec 31, 2026');

  const leapStart = toHoloceneEarth('2027-03-20');
  assert.equal(leapStart.holoceneYear, 11727);
  assert.equal(leapStart.yearLength, 366);
  assert.equal(leapStart.monthName, 'Monena');
  assert.equal(leapStart.monthLength, 31);
  assert.equal(leapStart.lunarDayLabel, 'Glow 5');

  const leapDay = toHoloceneEarth('2027-04-19');
  assert.equal(leapDay.monthName, 'Monena');
  assert.equal(leapDay.dayInMonth, 31);

  const leapEnd = toHoloceneEarth('2028-03-19');
  assert.equal(leapEnd.holoceneYear, 11727);
  assert.equal(leapEnd.dayOfYear, 366);
  assert.equal(leapEnd.monthName, 'Dodena');
  assert.equal(leapEnd.monthLength, 30);
  assert.equal(leapEnd.dayInMonth, 30);
  assert.equal(leapEnd.lunarDayLabel, 'Still 2');
});

test('parseIsoDateMs uses global UTC civil dates for full ISO timestamps', () => {
  const jan1 = toHoloceneEarth('2027-01-01T00:00:00Z');
  assert.equal(jan1.formattedFull, 'Still 2, Decena 12, 11726');
  assert.equal(jan1.romanLabel, 'Jan 1, 2027');

  const preEq = toHoloceneEarth('2026-03-19T23:30:00Z');
  assert.equal(preEq.holoceneYear, 11725);
  assert.equal(preEq.monthName, 'Dodena');
  assert.equal(preEq.dayInMonth, 30);
  assert.equal(preEq.romanLabel, 'Mar 19, 2026');
});

test('suggestThreeSlots includes both holoceneDate and romanDate metadata', () => {
  const slots = suggestThreeSlots([], '2026-12-31T15:00:00Z', '2026-12-31T20:00:00Z', 30, DEFAULT_FOCUS_CHARTER);
  assert.ok(slots.length > 0);
  assert.equal(slots[0]?.holoceneDate, 'Still 1, Decena 11, 11726');
  assert.equal(slots[0]?.romanDate, 'Dec 31, 2026');
});
