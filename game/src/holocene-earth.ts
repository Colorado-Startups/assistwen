// SPDX-License-Identifier: Apache-2.0
// Holocene Earth Calendar (HEC v2) browser-safe canonical converter.
// Pure Kepler Wave (30,31,31 | 32,31,31 | 30,30,30 | 29,30,30; leap Monena 31),
// global UTC (0 deg) anchor; local device midnight rollover in applyCalDom.

export type CalendarSystem = 'holocene' | 'roman';
export type LunarPhaseKind = 'New' | 'First' | 'Full' | 'Last';

export const DEFAULT_CALENDAR_SYSTEM: CalendarSystem = 'holocene';

export interface HoloceneEarthDate {
  readonly isoDate: string;
  readonly holoceneYear: number;
  readonly dayOfYear: number;
  readonly yearLength: number;
  readonly quarter: number;
  readonly quarterName: string;
  readonly monthIndex: number;
  readonly monthName: string;
  readonly monthLength: number;
  readonly dayInMonth: number;
  readonly solarArcDeg: number;
  readonly lunarDayLabel: string;
  readonly lunarPhaseKind: LunarPhaseKind;
  readonly lunarGlyph: string;
  readonly lunarOffsetDays: number;
  readonly formattedFull: string;
  readonly formattedCompact: string;
  readonly romanLabel: string;
  readonly isCardinal: boolean;
}

const DAY_MS = 86_400_000;

export const HEC_MONTHS: ReadonlyArray<{
  readonly name: string;
  readonly quarter: number;
  readonly quarterName: string;
  readonly baseDays: number;
  readonly arcDeg: number;
}> = Object.freeze([
  { name: 'Monena', quarter: 1, quarterName: 'Q1 Northward', baseDays: 30, arcDeg: 0 },
  { name: 'Dimena', quarter: 1, quarterName: 'Q1 Northward', baseDays: 31, arcDeg: 30 },
  { name: 'Trimena', quarter: 1, quarterName: 'Q1 Northward', baseDays: 31, arcDeg: 60 },
  { name: 'Tetrena', quarter: 2, quarterName: 'Q2 North', baseDays: 32, arcDeg: 90 },
  { name: 'Pentena', quarter: 2, quarterName: 'Q2 North', baseDays: 31, arcDeg: 120 },
  { name: 'Hexena', quarter: 2, quarterName: 'Q2 North', baseDays: 31, arcDeg: 150 },
  { name: 'Heptena', quarter: 3, quarterName: 'Q3 Southward', baseDays: 30, arcDeg: 180 },
  { name: 'Octena', quarter: 3, quarterName: 'Q3 Southward', baseDays: 30, arcDeg: 210 },
  { name: 'Ennena', quarter: 3, quarterName: 'Q3 Southward', baseDays: 30, arcDeg: 240 },
  { name: 'Decena', quarter: 4, quarterName: 'Q4 South', baseDays: 29, arcDeg: 270 },
  { name: 'Hendena', quarter: 4, quarterName: 'Q4 South', baseDays: 30, arcDeg: 300 },
  { name: 'Dodena', quarter: 4, quarterName: 'Q4 South', baseDays: 30, arcDeg: 330 },
]);

const ROMAN_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const EQUINOX_TERMS: ReadonlyArray<readonly [number, number, number]> = [
  [485, 324.96, 1934.136], [203, 337.23, 32964.467], [199, 342.08, 20.186],
  [182, 27.85, 445267.112], [156, 73.14, 45036.886], [136, 171.52, 22518.443],
  [77, 222.54, 65928.934], [74, 296.72, 3034.906], [70, 243.58, 9037.513],
  [58, 119.81, 33718.147], [52, 297.17, 150.678], [50, 21.02, 2281.226],
  [45, 247.54, 29929.562], [44, 325.15, 31555.956], [29, 60.93, 4443.417],
  [18, 155.12, 67555.328], [17, 288.79, 4562.452], [16, 198.04, 62894.029],
  [14, 199.76, 31436.921], [12, 95.39, 14577.848], [12, 287.11, 31931.756],
  [12, 320.81, 34777.259], [9, 227.73, 1222.114], [8, 15.45, 16859.074],
];

const PHASE_META: ReadonlyArray<{ readonly kind: LunarPhaseKind; readonly glyph: string; readonly prefix: string }> = [
  { kind: 'New', glyph: '○', prefix: 'Seed' },
  { kind: 'First', glyph: '◐', prefix: 'Glow' },
  { kind: 'Full', glyph: '●', prefix: 'Wane' },
  { kind: 'Last', glyph: '◑', prefix: 'Still' },
];

function parseIsoDateMs(isoOrTimestamp: string): { readonly ms: number; readonly isoDate: string; readonly dt: Date } {
  const raw = isoOrTimestamp.trim();
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) throw new Error(`Invalid timestamp: ${isoOrTimestamp}`);
    const utc = new Date(parsed);
    const y = utc.getUTCFullYear();
    const mo = utc.getUTCMonth();
    const d = utc.getUTCDate();
    const isoDate = `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dt = new Date(Date.UTC(y, mo, d));
    return { ms: dt.getTime(), isoDate, dt };
  }
  const isoDate = raw.slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) throw new Error(`Invalid ISO date: ${isoOrTimestamp}`);
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo || dt.getUTCDate() !== d) {
    throw new Error(`Calendar date out of range: ${isoOrTimestamp}`);
  }
  return { ms: dt.getTime(), isoDate, dt };
}

function northwardEquinoxUtcMidnight(gregYear: number): number {
  const y = (gregYear - 2000) / 1000;
  const jde0 = 2451623.80984 + 365242.37404 * y + 0.05169 * y * y - 0.00411 * y * y * y - 0.00057 * y * y * y * y;
  const T = (jde0 - 2451545.0) / 36525.0;
  const W = 35999.373 * T - 2.47;
  const dL = 1 + 0.0334 * Math.cos((W * Math.PI) / 180) + 0.0007 * Math.cos((2 * W * Math.PI) / 180);
  let S = 0;
  for (const [A, B, C] of EQUINOX_TERMS) S += A * Math.cos(((B + C * T) * Math.PI) / 180);
  const jdUtc = jde0 + (0.00001 * S) / dL - 69 / 86400;
  const utcMs = (jdUtc - 2440587.5) * DAY_MS;
  return Math.floor(utcMs / DAY_MS) * DAY_MS;
}

function lunarPhaseUtcDayMs(k: number): number {
  const T = k / 1236.85;
  const T2 = T * T;
  const T3 = T2 * T;
  const T4 = T3 * T;
  const rad = Math.PI / 180;
  const jde = 2451550.09766 + 29.530588861 * k + 0.00015437 * T2 - 0.000000150 * T3 + 0.00000000073 * T4;
  const E = 1 - 0.002516 * T - 0.0000074 * T2;
  const M = (2.5534 + 29.10535670 * k - 0.0000014 * T2 - 0.00000011 * T3) * rad;
  const Mp = (201.5643 + 385.81693528 * k + 0.0107582 * T2 + 0.00001238 * T3 - 0.000000058 * T4) * rad;
  const F = (160.7108 + 390.67050284 * k - 0.0016118 * T2 - 0.00000227 * T3 + 0.000000011 * T4) * rad;
  const O = (124.7746 - 1.56375588 * k + 0.0020672 * T2 + 0.00000215 * T3) * rad;
  const q = Math.round(((((k % 1) + 1) % 1) * 4)) % 4;
  let corr = 0;
  if (q === 0 || q === 2) {
    const c1 = q === 0 ? -0.40720 : -0.40614;
    const c2 = q === 0 ? 0.17241 : 0.17302;
    const c3 = q === 0 ? 0.01608 : 0.01614;
    const c4 = q === 0 ? 0.01039 : 0.01043;
    const c5 = q === 0 ? 0.00739 : 0.00734;
    const c6 = q === 0 ? -0.00514 : -0.00515;
    const c7 = q === 0 ? 0.00208 : 0.00209;
    corr = c1 * Math.sin(Mp) + c2 * E * Math.sin(M) + c3 * Math.sin(2 * Mp) + c4 * Math.sin(2 * F)
      + c5 * E * Math.sin(Mp - M) + c6 * E * Math.sin(Mp + M) + c7 * E * E * Math.sin(2 * M)
      - 0.00111 * Math.sin(Mp - 2 * F) - 0.00057 * Math.sin(Mp + 2 * F) + 0.00056 * E * Math.sin(2 * Mp + M)
      - 0.00042 * Math.sin(3 * Mp) + 0.00042 * E * Math.sin(M + 2 * F) + 0.00038 * E * Math.sin(M - 2 * F)
      - 0.00024 * E * Math.sin(2 * Mp - M) - 0.00017 * Math.sin(O);
  } else {
    corr = -0.62801 * Math.sin(Mp) + 0.17172 * E * Math.sin(M) - 0.01183 * E * Math.sin(Mp + M) + 0.00862 * Math.sin(2 * Mp)
      + 0.00804 * Math.sin(2 * F) + 0.00454 * E * Math.sin(Mp - M) + 0.00204 * E * E * Math.sin(2 * M)
      - 0.00180 * Math.sin(Mp - 2 * F) - 0.00070 * Math.sin(Mp + 2 * F) - 0.00040 * Math.sin(3 * Mp)
      - 0.00034 * E * Math.sin(2 * Mp - M) + 0.00032 * E * Math.sin(M + 2 * F) + 0.00032 * E * Math.sin(M - 2 * F)
      - 0.00028 * E * E * Math.sin(Mp + 2 * M) + 0.00027 * E * Math.sin(2 * Mp + M) - 0.00017 * Math.sin(O);
    const W = 0.00306 - 0.00038 * E * Math.cos(M) + 0.00026 * Math.cos(Mp) - 0.00002 * Math.cos(Mp - M)
      + 0.00002 * Math.cos(Mp + M) + 0.00002 * Math.cos(2 * F);
    corr += q === 1 ? W : -W;
  }
  const utcMs = (jde + corr - 69 / 86400 - 2440587.5) * DAY_MS;
  return Math.floor(utcMs / DAY_MS) * DAY_MS;
}

/** Converts any ISO date or timestamp (YYYY-MM-DD...) to the Holocene Earth Calendar v2 (Global UTC). */
export function toHoloceneEarth(isoOrTimestamp: string): HoloceneEarthDate {
  const { ms: targetMs, isoDate, dt } = parseIsoDateMs(isoOrTimestamp);
  const gYear = dt.getUTCFullYear();
  let eqYear = gYear;
  let eqStart = northwardEquinoxUtcMidnight(eqYear);
  if (targetMs < eqStart) {
    eqYear = gYear - 1;
    eqStart = northwardEquinoxUtcMidnight(eqYear);
  }
  const nextEqStart = northwardEquinoxUtcMidnight(eqYear + 1);
  const yearLength = Math.round((nextEqStart - eqStart) / DAY_MS);
  const doy = Math.round((targetMs - eqStart) / DAY_MS) + 1;
  const holoceneYear = eqYear + 9700;

  let rem = doy;
  let mIdx = 0;
  let mLen = 30;
  for (let i = 0; i < HEC_MONTHS.length; i += 1) {
    const entry = HEC_MONTHS[i]!;
    const len = i === 0 ? (yearLength >= 366 ? 31 : 30) : entry.baseDays;
    if (rem <= len) {
      mIdx = i;
      mLen = len;
      break;
    }
    rem -= len;
  }
  const meta = HEC_MONTHS[mIdx]!;
  const dayInMonth = rem;
  const solarArcDeg = Number((meta.arcDeg + ((dayInMonth - 1) / mLen) * 30).toFixed(1));

  const approxK = (targetMs / DAY_MS + 2440587.5 - 2451550.09766) / 29.530588861;
  const startStep = Math.floor(approxK * 4) - 2;
  let bestStep = startStep;
  let bestMs = lunarPhaseUtcDayMs(startStep / 4);
  for (let step = startStep + 1; step <= startStep + 6; step += 1) {
    const pMs = lunarPhaseUtcDayMs(step / 4);
    if (pMs <= targetMs && pMs >= bestMs) {
      bestMs = pMs;
      bestStep = step;
    }
  }
  const qIdx = ((bestStep % 4) + 4) % 4;
  const phase = PHASE_META[qIdx]!;
  const offset = Math.round((targetMs - bestMs) / DAY_MS);
  const lunarDayLabel = offset === 0 ? phase.kind : `${phase.prefix} ${offset}`;
  const romanLabel = `${ROMAN_SHORT[dt.getUTCMonth()]} ${dt.getUTCDate()}, ${gYear}`;

  return {
    isoDate,
    holoceneYear,
    dayOfYear: doy,
    yearLength,
    quarter: meta.quarter,
    quarterName: meta.quarterName,
    monthIndex: mIdx + 1,
    monthName: meta.name,
    monthLength: mLen,
    dayInMonth,
    solarArcDeg,
    lunarDayLabel,
    lunarPhaseKind: phase.kind,
    lunarGlyph: phase.glyph,
    lunarOffsetDays: offset,
    formattedFull: `${lunarDayLabel}, ${meta.name} ${dayInMonth}, ${holoceneYear}`,
    formattedCompact: `${meta.name} ${dayInMonth}, ${holoceneYear}`,
    romanLabel,
    isCardinal: (mIdx === 0 || mIdx === 3 || mIdx === 6 || mIdx === 9) && dayInMonth === 1,
  };
}

export function formatHoloceneCompact(isoOrTimestamp: string): string {
  return toHoloceneEarth(isoOrTimestamp).formattedCompact;
}

export function formatRomanDate(isoOrTimestamp: string): string {
  return toHoloceneEarth(isoOrTimestamp).romanLabel;
}

export function formatDualDate(
  isoOrTimestamp: string,
  primary: CalendarSystem = DEFAULT_CALENDAR_SYSTEM,
): { readonly primary: string; readonly secondary: string; readonly glyph: string } {
  const hec = toHoloceneEarth(isoOrTimestamp);
  return primary === 'holocene'
    ? { primary: hec.formattedFull, secondary: hec.romanLabel, glyph: hec.lunarGlyph }
    : { primary: hec.romanLabel, secondary: hec.formattedCompact, glyph: '' };
}

let calBound = false;
let activeSys: CalendarSystem = DEFAULT_CALENDAR_SYSTEM;

export function localIsoToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function applyCalDom(): void {
  if (typeof document === 'undefined') return;
  try {
    const saved = localStorage.getItem('assistwen_calendar_system');
    if (saved === 'roman' || saved === 'holocene') activeSys = saved;
  } catch { /* ignore storage errors */ }
  const panel = document.getElementById('chronoPanel');
  if (panel) panel.className = activeSys === 'holocene' ? 'panel-box cal-light-side' : 'panel-box cal-dark-side';
  document.getElementById('calHecBtn')?.setAttribute('aria-pressed', String(activeSys === 'holocene'));
  document.getElementById('calRecBtn')?.setAttribute('aria-pressed', String(activeSys === 'roman'));
  const out = document.getElementById('chronoDateReadout');
  if (out) {
    const d = formatDualDate(localIsoToday(), activeSys);
    out.textContent = `${d.glyph ? `${d.glyph} ` : ''}${d.primary} (${d.secondary})`;
  }
}

export function syncCalUi(onSwitch?: () => void): void {
  if (typeof document === 'undefined') return;
  if (!calBound) {
    calBound = true;
    try {
      const saved = localStorage.getItem('assistwen_calendar_system');
      if (saved === 'roman' || saved === 'holocene') activeSys = saved;
    } catch { /* ignore storage errors */ }
    const pick = (sys: CalendarSystem) => {
      activeSys = sys;
      try { localStorage.setItem('assistwen_calendar_system', sys); } catch { /* ignore */ }
      applyCalDom();
      onSwitch?.();
    };
    document.getElementById('calHecBtn')?.addEventListener('click', () => pick('holocene'));
    document.getElementById('calRecBtn')?.addEventListener('click', () => pick('roman'));
  }
  applyCalDom();
}
