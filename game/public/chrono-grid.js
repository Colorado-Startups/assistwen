import { DEFAULT_CALENDAR_SYSTEM, formatDualDate, syncCalUi } from './holocene-earth.js';
const DEFAULT_WORK_MINUTES = 480;
const DEFAULT_BUFFER_MINUTES = 15;
const CAP_WARNING_PCT = 70;
const CAP_CRITICAL_PCT = 85;
function extractEmailDomain(rawAddr) {
    const trimmed = rawAddr.trim();
    const bracket = trimmed.match(/<([^>]+)>/);
    const email = (bracket?.[1] ?? trimmed).trim();
    const at = email.lastIndexOf('@');
    return at >= 0 ? email.slice(at + 1).toLowerCase() : '';
}
function sameDomain(domain, ownerDomain) {
    const own = ownerDomain.trim().toLowerCase();
    if (!domain || !own)
        return false;
    return domain === own || domain.endsWith(`.${own}`);
}
export function isExternalMeeting(event, ownerDomain = '') {
    if (typeof event.isExternal === 'boolean')
        return event.isExternal;
    if (!ownerDomain.trim() || !event.attendees?.length)
        return false;
    return event.attendees.some((addr) => {
        const dom = extractEmailDomain(addr);
        return dom.length > 0 && !sameDomain(dom, ownerDomain);
    });
}
function normalizeEvent(event, index, ownerDomain = '') {
    const startAt = event.startAt ?? event.start_at ?? '';
    const endAt = event.endAt ?? event.end_at ?? '';
    const startMs = Date.parse(startAt);
    const endMs = Date.parse(endAt);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs)
        return null;
    const busyStatus = (event.busyStatus ?? event.busy_status ?? 'busy').toLowerCase();
    if (busyStatus === 'cancelled')
        return null;
    const external = busyStatus !== 'free' && isExternalMeeting(event, ownerDomain);
    return {
        id: event.id ?? event.event_uid ?? `ev-${index}`,
        title: event.title || 'Busy block',
        startAt,
        endAt,
        startMs,
        endMs,
        dayKey: new Date(startMs).toISOString().slice(0, 10),
        busyStatus,
        isExternal: external,
        bufferMinutes: external ? DEFAULT_BUFFER_MINUTES : 0,
    };
}
export function calculateBufferMinutes(events, bufferPerSide = DEFAULT_BUFFER_MINUTES, ownerDomain = '') {
    const side = Math.max(0, Math.round(bufferPerSide));
    let total = 0;
    for (let i = 0; i < events.length; i += 1) {
        const ev = events[i];
        if (!ev)
            continue;
        const norm = normalizeEvent(ev, i, ownerDomain);
        if (norm && norm.isExternal && norm.busyStatus !== 'free') {
            total += side * 2;
        }
    }
    return total;
}
function summarizeLoad(busyMinutes, safeWork) {
    const pct = Math.min(100, Math.round((busyMinutes / safeWork) * 100));
    const warningLevel = pct >= CAP_CRITICAL_PCT ? 'red' : pct >= CAP_WARNING_PCT ? 'yellow' : 'safe';
    return {
        busyMinutes,
        workMinutes: safeWork,
        pct,
        overCap: pct >= CAP_WARNING_PCT,
        warningLevel,
    };
}
export function computeChronoLoad(events, workMinutes = DEFAULT_WORK_MINUTES, ownerDomain = '', dayKey) {
    const safeWork = Math.max(60, Math.round(workMinutes));
    const clipStart = dayKey ? Date.parse(`${dayKey}T00:00:00Z`) : Number.NEGATIVE_INFINITY;
    const clipEnd = dayKey && Number.isFinite(clipStart) ? clipStart + 86_400_000 : Number.POSITIVE_INFINITY;
    const intervals = [];
    for (let i = 0; i < events.length; i += 1) {
        const ev = events[i];
        if (!ev)
            continue;
        const norm = normalizeEvent(ev, i, ownerDomain);
        if (!norm || norm.busyStatus === 'free')
            continue;
        const s = Math.max(clipStart, norm.startMs);
        const e = Math.min(clipEnd, norm.endMs);
        if (e > s)
            intervals.push([s, e]);
    }
    intervals.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [s, e] of intervals) {
        const last = merged[merged.length - 1];
        if (last && s <= last[1]) {
            last[1] = Math.max(last[1], e);
        }
        else {
            merged.push([s, e]);
        }
    }
    let busyMinutes = 0;
    for (const [s, e] of merged) {
        busyMinutes += Math.round((e - s) / 60_000);
    }
    return summarizeLoad(busyMinutes, safeWork);
}
function formatTimeRange(startIso, endIso) {
    const s = Date.parse(startIso);
    const e = Date.parse(endIso);
    if (!Number.isFinite(s) || !Number.isFinite(e))
        return 'Time TBD';
    const sTime = new Date(s).toISOString().slice(11, 16);
    const eTime = new Date(e).toISOString().slice(11, 16);
    const mins = Math.max(5, Math.round((e - s) / 60_000));
    return `${sTime}-${eTime} UTC (${mins}m)`;
}
function overlaps(aStart, aEnd, bStart, bEnd) {
    return aStart < bEnd && bStart < aEnd;
}
const DAY_MS = 86_400_000;
function addUtcDaysInRange(daySet, startMs, endMs) {
    const firstDayMs = Math.floor(startMs / DAY_MS) * DAY_MS;
    const lastDayMs = Math.floor((endMs - 1) / DAY_MS) * DAY_MS;
    for (let d = firstDayMs; d <= lastDayMs; d += DAY_MS) {
        daySet.add(new Date(d).toISOString().slice(0, 10));
    }
}
function slotHitsFocus(slotStartMs, slotEndMs, charters) {
    const firstDayMs = Math.floor(slotStartMs / DAY_MS) * DAY_MS;
    const lastDayMs = Math.floor((slotEndMs - 1) / DAY_MS) * DAY_MS;
    for (let d = firstDayMs; d <= lastDayMs; d += DAY_MS) {
        const dayKey = new Date(d).toISOString().slice(0, 10);
        for (const charter of charters) {
            if (charter.protected === false)
                continue;
            if (charter.dayIso && charter.dayIso !== dayKey)
                continue;
            const fStart = Date.parse(`${dayKey}T${String(charter.startHourUtc).padStart(2, '0')}:00:00Z`);
            const fEnd = Date.parse(`${dayKey}T${String(charter.endHourUtc).padStart(2, '0')}:00:00Z`);
            if (Number.isFinite(fStart) && Number.isFinite(fEnd) && overlaps(slotStartMs, slotEndMs, fStart, fEnd)) {
                return true;
            }
        }
    }
    return false;
}
export function buildChronoGridModel(data) {
    const ownerDomain = data.ownerDomain ?? '';
    const viewMode = data.viewMode ?? 'week';
    const perDayWorkMinutes = Math.max(60, Math.round(data.workMinutes ?? DEFAULT_WORK_MINUTES));
    const normalizedEvents = [];
    for (let i = 0; i < data.events.length; i += 1) {
        const ev = data.events[i];
        if (!ev)
            continue;
        const norm = normalizeEvent(ev, i, ownerDomain);
        if (norm)
            normalizedEvents.push(norm);
    }
    normalizedEvents.sort((a, b) => a.startMs - b.startMs);
    const totalBufferMinutes = calculateBufferMinutes(data.events, DEFAULT_BUFFER_MINUTES, ownerDomain);
    const safeSlots = [];
    for (const slot of data.slots) {
        const sMs = Date.parse(slot.startAt);
        const eMs = Date.parse(slot.endAt);
        if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs)
            continue;
        const dayKey = new Date(sMs).toISOString().slice(0, 10);
        const conflictsWithEvent = normalizedEvents.some((ev) => ev.busyStatus !== 'free' && overlaps(sMs, eMs, ev.startMs, ev.endMs));
        const conflictsWithBuffer = normalizedEvents.some((ev) => ev.busyStatus !== 'free' &&
            ev.bufferMinutes > 0 &&
            !overlaps(sMs, eMs, ev.startMs, ev.endMs) &&
            overlaps(sMs, eMs, ev.startMs - ev.bufferMinutes * 60_000, ev.endMs + ev.bufferMinutes * 60_000));
        const conflictsWithFocus = slotHitsFocus(sMs, eMs, data.focusCharters);
        safeSlots.push({
            slot,
            dayKey,
            label: slot.label ?? formatTimeRange(slot.startAt, slot.endAt),
            conflictsWithEvent,
            conflictsWithBuffer,
            conflictsWithFocus,
            safe: !conflictsWithEvent && !conflictsWithBuffer && !conflictsWithFocus,
        });
    }
    const daySet = new Set();
    for (const ev of normalizedEvents)
        addUtcDaysInRange(daySet, ev.startMs, ev.endMs);
    for (const s of safeSlots) {
        const sMs = Date.parse(s.slot.startAt);
        const eMs = Date.parse(s.slot.endAt);
        if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs) {
            addUtcDaysInRange(daySet, sMs, eMs);
        }
    }
    for (const fc of data.focusCharters) {
        if (fc.dayIso)
            daySet.add(fc.dayIso);
    }
    if (daySet.size === 0)
        daySet.add(new Date().toISOString().slice(0, 10));
    const sortedDays = [...daySet].sort();
    const visibleDays = viewMode === 'day' ? sortedDays.slice(0, 1) : sortedDays;
    const days = visibleDays.map((dayKey) => {
        const dayStart = Date.parse(`${dayKey}T00:00:00Z`);
        const dayEnd = dayStart + DAY_MS;
        return {
            dayKey,
            load: computeChronoLoad(data.events, perDayWorkMinutes, ownerDomain, dayKey),
            events: normalizedEvents.filter((ev) => overlaps(ev.startMs, ev.endMs, dayStart, dayEnd)),
            focusCharters: data.focusCharters.filter((fc) => !fc.dayIso || fc.dayIso === dayKey),
            slots: safeSlots.filter((s) => overlaps(Date.parse(s.slot.startAt), Date.parse(s.slot.endAt), dayStart, dayEnd)),
        };
    });
    const firstDay = days[0];
    const load = viewMode === 'day' && firstDay
        ? firstDay.load
        : summarizeLoad(days.reduce((sum, d) => sum + d.load.busyMinutes, 0), Math.max(1, days.length) * perDayWorkMinutes);
    return { viewMode, load, totalBufferMinutes, days, safeSlots };
}
function makeEl(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className)
        node.className = className;
    if (text !== undefined)
        node.textContent = text;
    return node;
}
export function mountChronoGrid(container, data, callbacks) {
    if (!container)
        return;
    const doc = container.ownerDocument ?? document;
    let activeView = data.viewMode ?? 'week';
    let activeCalendar = DEFAULT_CALENDAR_SYSTEM;
    try {
        const saved = doc.defaultView?.localStorage?.getItem('assistwen_calendar_system');
        if (saved === 'roman' || saved === 'holocene')
            activeCalendar = saved;
    }
    catch { }
    const protectedOverrides = new Map();
    const effectiveCharters = () => data.focusCharters.map((ch) => {
        const override = protectedOverrides.get(ch.id);
        return override === undefined ? ch : { ...ch, protected: override };
    });
    const renderGrid = () => {
        const charters = effectiveCharters();
        const model = buildChronoGridModel({ ...data, focusCharters: charters, viewMode: activeView });
        const root = makeEl(doc, 'section', activeCalendar === 'holocene' ? 'arena-chrono-grid cal-light-side' : 'arena-chrono-grid cal-dark-side');
        const header = makeEl(doc, 'div', 'pane-head');
        header.append(makeEl(doc, 'h2', '', activeCalendar === 'holocene' ? 'Holocene Earth Chrono-Grid' : 'Roman Empire Chrono-Grid'));
        if (data.targetCard) {
            header.append(makeEl(doc, 'span', 'pill', `Target: ${data.targetCard.subject} (${data.targetCard.fromAddr})`));
        }
        const controls = makeEl(doc, 'div', 'controls');
        const hecBtn = makeEl(doc, 'button', 'btn-cal-hec', 'Holocene Earth');
        hecBtn.type = 'button';
        hecBtn.setAttribute('aria-pressed', String(activeCalendar === 'holocene'));
        hecBtn.addEventListener('click', () => {
            activeCalendar = 'holocene';
            try {
                doc.defaultView?.localStorage?.setItem('assistwen_calendar_system', 'holocene');
            }
            catch { }
            syncCalUi();
            renderGrid();
        });
        const recBtn = makeEl(doc, 'button', 'btn-cal-rec', 'Roman Empire');
        recBtn.type = 'button';
        recBtn.setAttribute('aria-pressed', String(activeCalendar === 'roman'));
        recBtn.addEventListener('click', () => {
            activeCalendar = 'roman';
            try {
                doc.defaultView?.localStorage?.setItem('assistwen_calendar_system', 'roman');
            }
            catch { }
            syncCalUi();
            renderGrid();
        });
        const dayBtn = makeEl(doc, 'button', 'btn-secondary', 'Day View');
        dayBtn.type = 'button';
        dayBtn.setAttribute('aria-pressed', String(activeView === 'day'));
        dayBtn.addEventListener('click', () => {
            activeView = 'day';
            renderGrid();
        });
        const weekBtn = makeEl(doc, 'button', 'btn-secondary', 'Week View');
        weekBtn.type = 'button';
        weekBtn.setAttribute('aria-pressed', String(activeView === 'week'));
        weekBtn.addEventListener('click', () => {
            activeView = 'week';
            renderGrid();
        });
        controls.append(hecBtn, recBtn, dayBtn, weekBtn);
        header.append(controls);
        root.append(header);
        const loadBox = makeEl(doc, 'div', 'panel-box');
        const loadHead = makeEl(doc, 'div', 'pane-head');
        const scopePrefix = activeView === 'day' ? 'Day Load' : `Week Load (${model.days.length}d)`;
        const statusLabel = model.load.warningLevel === 'red'
            ? `${scopePrefix} ${model.load.pct}% (Red Alert >= 70% Cap)`
            : model.load.warningLevel === 'yellow'
                ? `${scopePrefix} ${model.load.pct}% (Yellow Warning >= 70% Cap)`
                : `${scopePrefix} ${model.load.pct}% (Within 70% Cap)`;
        const loadPill = makeEl(doc, 'span', model.load.overCap ? 'pill warn' : 'pill shield', statusLabel);
        const bufferPill = makeEl(doc, 'span', 'pill', `15m External Buffers: ${model.totalBufferMinutes}m`);
        loadHead.append(loadPill, bufferPill);
        const track = makeEl(doc, 'div', 'meter-track');
        const fill = makeEl(doc, 'div', model.load.overCap ? 'meter-fill over' : 'meter-fill');
        fill.style.width = `${model.load.pct}%`;
        fill.setAttribute('data-warning-level', model.load.warningLevel);
        track.append(fill);
        loadBox.append(loadHead, track);
        root.append(loadBox);
        if (charters.length > 0) {
            const charterBox = makeEl(doc, 'div', 'panel-box');
            charterBox.append(makeEl(doc, 'strong', '', 'Protected Focus Charters'));
            const charterList = makeEl(doc, 'div', 'chip-row');
            for (const charter of charters) {
                const isProtected = charter.protected !== false;
                const item = makeEl(doc, 'div', 'badge', `${charter.label} (${String(charter.startHourUtc).padStart(2, '0')}:00-${String(charter.endHourUtc).padStart(2, '0')}:00 UTC)`);
                if (callbacks.onProtectFocus) {
                    const protectBtn = makeEl(doc, 'button', isProtected ? 'btn-secondary' : 'btn-primary', isProtected ? 'Protected' : 'Protect Focus');
                    protectBtn.type = 'button';
                    protectBtn.setAttribute('aria-pressed', String(isProtected));
                    protectBtn.setAttribute('aria-label', `${isProtected ? 'Unprotect' : 'Protect Focus'} ${charter.label}`);
                    protectBtn.addEventListener('click', () => {
                        protectedOverrides.set(charter.id, !isProtected);
                        callbacks.onProtectFocus?.(charter.id);
                        renderGrid();
                    });
                    item.append(doc.createTextNode(' '), protectBtn);
                }
                charterList.append(item);
            }
            charterBox.append(charterList);
            root.append(charterBox);
        }
        const columnsWrap = makeEl(doc, 'div', 'chrono-columns');
        for (const day of model.days) {
            const col = makeEl(doc, 'div', 'panel-box');
            const dayHead = makeEl(doc, 'div', 'pane-head');
            const dualDay = formatDualDate(day.dayKey, activeCalendar);
            dayHead.append(makeEl(doc, 'h3', '', `${dualDay.glyph ? `${dualDay.glyph} ` : ''}${dualDay.primary}`));
            dayHead.append(makeEl(doc, 'span', 'sub', dualDay.secondary));
            dayHead.append(makeEl(doc, 'span', day.load.overCap ? 'pill warn' : 'pill shield', `${day.load.pct}% load`));
            col.append(dayHead);
            for (const fc of day.focusCharters) {
                if (fc.protected === false)
                    continue;
                col.append(makeEl(doc, 'div', 'badge', `Focus Block: ${fc.label} (${String(fc.startHourUtc).padStart(2, '0')}:00-${String(fc.endHourUtc).padStart(2, '0')}:00 UTC)`));
            }
            if (day.events.length === 0) {
                col.append(makeEl(doc, 'p', 'sub', 'No calendar meetings on this day.'));
            }
            else {
                for (const ev of day.events) {
                    const card = makeEl(doc, 'div', 'hand-card');
                    card.append(makeEl(doc, 'strong', '', ev.title));
                    card.append(makeEl(doc, 'div', 'sub', formatTimeRange(ev.startAt, ev.endAt)));
                    if (ev.isExternal) {
                        card.append(makeEl(doc, 'span', 'pill warn', 'External: +15m pre/post buffer'));
                    }
                    col.append(card);
                }
            }
            columnsWrap.append(col);
        }
        root.append(columnsWrap);
        const visibleSlots = model.days.flatMap((day) => day.slots);
        const slotBox = makeEl(doc, 'div', 'panel-box');
        slotBox.append(makeEl(doc, 'strong', '', 'Safe Slot Proposals'));
        if (visibleSlots.length === 0) {
            slotBox.append(makeEl(doc, 'p', 'sub', 'No open slots available in window.'));
        }
        else {
            const slotList = makeEl(doc, 'div', 'hand-list');
            for (const item of visibleSlots) {
                const row = makeEl(doc, 'div', 'hand-card');
                const status = item.safe
                    ? 'Safe (conflict-free)'
                    : item.conflictsWithFocus
                        ? 'Overlaps Focus Charter'
                        : item.conflictsWithBuffer
                            ? 'Touches 15m external buffer'
                            : 'Overlaps busy meeting';
                const slotDual = formatDualDate(item.dayKey, activeCalendar);
                row.append(makeEl(doc, 'strong', '', item.label));
                row.append(makeEl(doc, 'div', 'sub', `${slotDual.primary} (${slotDual.secondary}) | ${status}`));
                const btn = makeEl(doc, 'button', item.safe ? 'btn-primary' : 'btn-warn', item.safe ? 'Propose Safe Slot' : 'Slot Blocked');
                btn.type = 'button';
                if (item.safe) {
                    btn.setAttribute('aria-label', `Propose Safe Slot ${item.label} on ${item.dayKey}`);
                    btn.addEventListener('click', () => callbacks.onProposeSlot(item.slot));
                }
                else {
                    btn.disabled = true;
                    btn.setAttribute('aria-label', `Slot Blocked ${item.label} on ${item.dayKey}: ${status}`);
                }
                row.append(btn);
                slotList.append(row);
            }
            slotBox.append(slotList);
        }
        root.append(slotBox);
        container.replaceChildren(root);
    };
    renderGrid();
}
