// SPDX-License-Identifier: Apache-2.0
// Chrono Calendar Engine: Focus Charters, 70% meeting-cap guardrails,
// Inline 3-Chip conflict-free Slot Picker, and thread-to-event context inheritance.
import { toHoloceneEarth } from './holocene-earth.ts';

export interface CalendarBusyBlock {
  readonly startAt: string;
  readonly endAt: string;
  readonly title?: string;
  readonly busyStatus?: 'busy' | 'free' | string;
}

export interface FocusBlock {
  readonly startHourUtc: number;
  readonly endHourUtc: number;
  readonly label: string;
}

export interface FocusCharter {
  readonly workStartHourUtc: number;
  readonly workEndHourUtc: number;
  readonly meetingCapRatio: number;
  readonly bufferMinutes: number;
  readonly tzLabel: string;
  readonly protectedBlocks: readonly FocusBlock[];
}

export const DEFAULT_FOCUS_CHARTER: FocusCharter = {
  workStartHourUtc: 15, // 9am MT
  workEndHourUtc: 23, // 5pm MT
  meetingCapRatio: 0.7,
  bufferMinutes: 15,
  tzLabel: 'UTC',
  protectedBlocks: [{ startHourUtc: 15, endHourUtc: 16, label: 'Morning Focus Block' }],
};

export interface MeetingLoadSummary {
  readonly busyMinutes: number;
  readonly workMinutes: number;
  readonly loadRatio: number;
  readonly overCapWarning: boolean;
  readonly remainingUnderCapMinutes: number;
}

export interface SlotChip {
  readonly id: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly label: string;
  readonly holoceneDate?: string;
  readonly romanDate?: string;
  readonly tzLabel: string;
  readonly score: number;
}

export interface CalendarEventProposal {
  readonly title: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly tzLabel: string;
  readonly attendees: string[];
  readonly requiresApproval: true;
  readonly overCapWarning: boolean;
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Calculates busy minutes after merging overlapping multi-calendar intervals,
 * returning load ratio and whether meetings meet or exceed the 70% cap.
 */
export function computeMeetingLoad(
  events: readonly CalendarBusyBlock[],
  dayIsoDate: string,
  charter: FocusCharter = DEFAULT_FOCUS_CHARTER,
): MeetingLoadSummary {
  const workMinutes = Math.max(60, (charter.workEndHourUtc - charter.workStartHourUtc) * 60);
  const dayStartMs = Date.parse(`${dayIsoDate}T${String(charter.workStartHourUtc).padStart(2, '0')}:00:00Z`);
  const dayEndMs = Date.parse(`${dayIsoDate}T${String(charter.workEndHourUtc).padStart(2, '0')}:00:00Z`);

  const intervals: Array<[number, number]> = [];
  for (const ev of events) {
    if (ev.busyStatus === 'free' || ev.busyStatus === 'cancelled') continue;
    const s = Math.max(dayStartMs, Date.parse(ev.startAt));
    const e = Math.min(dayEndMs, Date.parse(ev.endAt));
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
      intervals.push([s, e]);
    }
  }
  intervals.sort((a, b) => a[0] - b[0]);

  const merged: Array<[number, number]> = [];
  for (const [s, e] of intervals) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
  }

  let busyMinutes = 0;
  for (const [s, e] of merged) {
    busyMinutes += Math.round((e - s) / 60_000);
  }

  const loadRatio = Number((busyMinutes / workMinutes).toFixed(4));
  const capMinutes = Math.floor(workMinutes * charter.meetingCapRatio);
  return {
    busyMinutes,
    workMinutes,
    loadRatio,
    overCapWarning: loadRatio >= charter.meetingCapRatio,
    remainingUnderCapMinutes: Math.max(0, capMinutes - busyMinutes),
  };
}

function buildSlotCandidate(
  cursor: number,
  durMs: number,
  startMs: number,
  durationMinutes: number,
  busyRanges: ReadonlyArray<{ readonly start: number; readonly end: number }>,
  charter: FocusCharter,
): (SlotChip & { readonly hitsFocus: boolean }) | null {
  const slotEnd = cursor + durMs;
  const d = new Date(cursor);
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
  const endHour = hour + durationMinutes / 60;
  if (hour < charter.workStartHourUtc || endHour > charter.workEndHourUtc) return null;
  if (busyRanges.some((r) => overlaps(cursor, slotEnd, r.start, r.end))) return null;

  const hitsFocus = charter.protectedBlocks.some((b) => overlaps(hour, endHour, b.startHourUtc, b.endHourUtc));
  const startIso = d.toISOString();
  const endIso = new Date(slotEnd).toISOString();
  const decay = Math.min(500, Math.round((cursor - startMs) / (60 * 60_000)));
  const hec = toHoloceneEarth(startIso);
  return {
    id: `slot-${startIso}`,
    startAt: startIso,
    endAt: endIso,
    label: `${startIso.slice(0, 10)} ${startIso.slice(11, 16)} ${charter.tzLabel}`,
    holoceneDate: hec.formattedFull,
    romanDate: hec.romanLabel,
    tzLabel: charter.tzLabel,
    score: (hitsFocus ? 200 : 1000) - decay,
    hitsFocus,
  };
}

/**
 * Suggests up to 3 conflict-free slot chips inside a target UTC window.
 * Protected FocusBlocks are strictly penalized below all non-focus slots across multi-day windows.
 */
export function suggestThreeSlots(
  events: readonly CalendarBusyBlock[],
  windowStartIso: string,
  windowEndIso: string,
  durationMinutes = 30,
  charter: FocusCharter = DEFAULT_FOCUS_CHARTER,
): SlotChip[] {
  const startMs = Date.parse(windowStartIso);
  const endMs = Date.parse(windowEndIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || durationMinutes <= 0) {
    return [];
  }

  const bufferMs = charter.bufferMinutes * 60_000;
  const durMs = durationMinutes * 60_000;
  const busyRanges = events
    .filter((e) => e.busyStatus !== 'free' && e.busyStatus !== 'cancelled')
    .map((e) => ({ start: Date.parse(e.startAt) - bufferMs, end: Date.parse(e.endAt) + bufferMs }))
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end));

  const candidates: Array<SlotChip & { readonly hitsFocus: boolean }> = [];
  for (let cursor = startMs; cursor + durMs <= endMs; cursor += 30 * 60_000) {
    const candidate = buildSlotCandidate(cursor, durMs, startMs, durationMinutes, busyRanges, charter);
    if (candidate) candidates.push(candidate);
  }

  return candidates
    .sort((a, b) => Number(a.hitsFocus) - Number(b.hitsFocus) || b.score - a.score)
    .slice(0, 3)
    .map(({ hitsFocus: _omit, ...chip }) => chip);
}

/** Builds an approval-gated calendar proposal inheriting context from an email thread. */
export function buildEventProposalFromThread(params: {
  readonly subject: string;
  readonly fromAddr: string;
  readonly extraAttendees?: readonly string[];
  readonly ownerAddr: string;
  readonly slot: SlotChip;
  readonly existingDayEvents?: readonly CalendarBusyBlock[];
  readonly charter?: FocusCharter;
}): CalendarEventProposal {
  const cleanTitle = params.subject
    .replace(/^(\s*(re|fwd?)\s*:\s*)+/i, '')
    .trim() || 'Sync Meeting';
  const attendees = Array.from(
    new Set(
      [params.fromAddr, ...(params.extraAttendees ?? []), params.ownerAddr]
        .map((a) => a.toLowerCase().trim())
        .filter(Boolean),
    ),
  );
  const charter = params.charter ?? DEFAULT_FOCUS_CHARTER;
  const load = computeMeetingLoad(
    params.existingDayEvents ?? [],
    params.slot.startAt.slice(0, 10),
    charter,
  );
  const slotMins = Math.round((Date.parse(params.slot.endAt) - Date.parse(params.slot.startAt)) / 60_000);
  const projectedRatio = (load.busyMinutes + slotMins) / load.workMinutes;

  return {
    title: cleanTitle,
    startAt: params.slot.startAt,
    endAt: params.slot.endAt,
    tzLabel: params.slot.tzLabel,
    attendees,
    requiresApproval: true,
    overCapWarning: load.overCapWarning || projectedRatio >= charter.meetingCapRatio,
  };
}
