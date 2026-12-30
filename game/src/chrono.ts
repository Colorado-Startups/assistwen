export interface ChronoEventInput {
  readonly startAt: string;
  readonly endAt: string;
  readonly busyStatus?: string;
}

export function computeLoadPct(
  events: readonly ChronoEventInput[],
  workMinutes = 480,
): { readonly pct: number; readonly overCap: boolean; readonly busyMinutes: number } {
  let busy = 0;
  for (const ev of events) {
    if (ev.busyStatus === 'free' || ev.busyStatus === 'cancelled') continue;
    const ms = Math.max(0, Date.parse(ev.endAt) - Date.parse(ev.startAt));
    if (Number.isFinite(ms)) busy += ms / 60000;
  }
  const pct = Math.round((busy / Math.max(60, workMinutes)) * 100);
  return { pct: Math.min(100, pct), overCap: pct >= 70, busyMinutes: Math.round(busy) };
}

export function formatSlotLabel(startIso: string, endIso: string): string {
  const s = new Date(startIso);
  const e = new Date(endIso);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return 'Open slot';
  const mins = Math.max(15, Math.round((e.getTime() - s.getTime()) / 60000));
  return `${s.toISOString().slice(11, 16)} UTC (${mins}m)`;
}

export function findExternalRecipients(recipients: readonly string[], ownerDomain: string): string[] {
  const own = String(ownerDomain || '').toLowerCase();
  if (!own) return [];
  const out: string[] = [];
  for (const addr of recipients || []) {
    const raw = String(addr || '').trim();
    const match = raw.match(/<([^>]+)>/);
    const email = (match?.[1] ?? raw).trim();
    const at = email.lastIndexOf('@');
    if (at < 0) continue;
    const dom = email.slice(at + 1).toLowerCase();
    if (dom && dom !== own) out.push(email);
  }
  return out;
}

export function deriveOpenSlots(
  events: readonly ChronoEventInput[],
  nowMs = Date.now(),
): Array<{ readonly startAt: string; readonly endAt: string }> {
  const base = Math.ceil(nowMs / 1_800_000) * 1_800_000;
  const busy = events
    .filter((e) => e.busyStatus !== 'free' && e.busyStatus !== 'cancelled')
    .map((e) => [Date.parse(e.startAt), Date.parse(e.endAt)] as const)
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e));
  const out: Array<{ readonly startAt: string; readonly endAt: string }> = [];
  for (let i = 0; i < 96 && out.length < 3; i += 1) {
    const s = base + i * 1_800_000;
    const e = s + 1_800_000;
    const hr = new Date(s).getUTCHours();
    if (hr < 15 || hr >= 23) continue;
    if (!busy.some(([bs, be]) => s < be && bs < e)) {
      out.push({ startAt: new Date(s).toISOString(), endAt: new Date(e).toISOString() });
    }
  }
  return out;
}
