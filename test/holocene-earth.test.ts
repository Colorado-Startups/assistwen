import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CALENDAR_SYSTEM,
  formatDualDate,
  toHoloceneEarth,
} from '../src/calendar/holocene-earth.ts';
import { DEFAULT_FOCUS_CHARTER, suggestThreeSlots } from '../src/calendar/chrono.ts';

test('Holocene Earth Calendar anchors equinoxes, solstices, and leap year 11728', () => {
  assert.equal(DEFAULT_CALENDAR_SYSTEM, 'holocene');

  const sp = toHoloceneEarth('2026-03-20');
  assert.equal(sp.holoceneYear, 11726);
  assert.equal(sp.monthName, 'Monena');
  assert.equal(sp.dayInMonth, 1);
  assert.equal(sp.lunarDayLabel, 'Seed 2');
  assert.equal(sp.isCardinal, true);

  const su = toHoloceneEarth('2026-06-21');
  assert.equal(su.monthName, 'Tetrena');
  assert.equal(su.dayInMonth, 1);
  assert.equal(su.lunarDayLabel, 'First');

  const au = toHoloceneEarth('2026-09-22');
  assert.equal(au.monthName, 'Heptena');
  assert.equal(au.dayInMonth, 1);
  assert.equal(au.lunarDayLabel, 'Glow 4');

  const wi = toHoloceneEarth('2026-12-21');
  assert.equal(wi.monthName, 'Decena');
  assert.equal(wi.dayInMonth, 1);
  assert.equal(wi.lunarDayLabel, 'Glow 5');

  const dec31 = toHoloceneEarth('2026-12-31');
  assert.equal(dec31.formattedFull, 'Still 1, Decena 11, 11726');
  assert.equal(dec31.romanLabel, 'Dec 31, 2026');

  const dual = formatDualDate('2026-12-31');
  assert.equal(dual.primary, 'Still 1, Decena 11, 11726');
  assert.equal(dual.secondary, 'Dec 31, 2026');

  const leapEnd = toHoloceneEarth('2029-03-19');
  assert.equal(leapEnd.holoceneYear, 11728);
  assert.equal(leapEnd.dayOfYear, 366);
  assert.equal(leapEnd.monthName, 'Dodena');
  assert.equal(leapEnd.dayInMonth, 30);
});

test('parseIsoDateMs shifts full UTC evening timestamps to 105W MST civil dates', () => {
  const eve = toHoloceneEarth('2027-01-01T00:00:00Z');
  assert.equal(eve.formattedFull, 'Still 1, Decena 11, 11726');
  assert.equal(eve.romanLabel, 'Dec 31, 2026');

  const preEq = toHoloceneEarth('2026-03-20T03:00:00Z');
  assert.equal(preEq.holoceneYear, 11725);
  assert.equal(preEq.monthName, 'Dodena');
  assert.equal(preEq.dayInMonth, 29);
  assert.equal(preEq.romanLabel, 'Mar 19, 2026');
});

test('suggestThreeSlots includes both holoceneDate and romanDate metadata', () => {
  const slots = suggestThreeSlots([], '2026-12-31T15:00:00Z', '2026-12-31T20:00:00Z', 30, DEFAULT_FOCUS_CHARTER);
  assert.ok(slots.length > 0);
  assert.equal(slots[0]?.holoceneDate, 'Still 1, Decena 11, 11726');
  assert.equal(slots[0]?.romanDate, 'Dec 31, 2026');
});
