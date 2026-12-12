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
    if (ev.busyStatus === 'free') continue;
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
