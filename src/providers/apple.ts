// SPDX-License-Identifier: Apache-2.0
// Apple iCloud / Apple Business Mail & CalDAV portable adapter.
// Authenticates with OS-Keyring App-Specific Passwords over HTTPS CalDAV and IMAP metadata.
// Never uses direct mail submission transports; draft composition delegates to the host Mail client.

export interface AppleImapMetadataInput {
  readonly accountId: string;
  readonly messageId: string;
  readonly fromAddr: string;
  readonly toAddrs: readonly string[];
  readonly subject: string;
  readonly dateIso: string;
  readonly folder: string;
  readonly bodyText: string;
  readonly attachmentNames?: readonly string[];
}

export interface AppleCalDavEvent {
  readonly uid: string;
  readonly summary: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly tz: string;
  readonly busyStatus: 'busy' | 'free';
}

/** Validates Apple iCloud / Apple Business CalDAV endpoints strictly over HTTPS. */
export function assertAppleCalDavHost(rawUrl: string): URL {
  const u = new URL(rawUrl);
  if (
    u.protocol !== 'https:' ||
    (u.hostname !== 'caldav.icloud.com' && !u.hostname.endsWith('.icloud.com'))
  ) {
    throw new Error(`Disallowed Apple CalDAV host: ${u.hostname}`);
  }
  return u;
}

/** Builds an Authorization header from an Apple ID and 2FA App-Specific Password without storing them. */
export function buildAppleBasicAuthHeader(appleId: string, appSpecificPassword: string): string {
  const cleanId = appleId.trim();
  const cleanPass = appSpecificPassword.trim();
  if (!cleanId || !cleanPass) {
    throw new Error('Apple ID and App-Specific Password are required');
  }
  const bytes = new TextEncoder().encode(`${cleanId}:${cleanPass}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toIcsUtcStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid ISO timestamp for CalDAV query: ${iso}`);
  }
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** Generates a CalDAV calendar-query REPORT XML body for a UTC window. */
export function buildCalDavReportXml(startIso: string, endIso: string): string {
  const start = escapeXml(toIcsUtcStamp(startIso));
  const end = escapeXml(toIcsUtcStamp(endIso));
  return [
    '<?xml version="1.0" encoding="utf-8" ?>',
    '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">',
    '  <d:prop>',
    '    <d:getetag/>',
    '    <c:calendar-data/>',
    '  </d:prop>',
    '  <c:filter>',
    '    <c:comp-filter name="VCALENDAR">',
    '      <c:comp-filter name="VEVENT">',
    `        <c:time-range start="${start}" end="${end}"/>`,
    '      </c:comp-filter>',
    '    </c:comp-filter>',
    '  </c:filter>',
    '</c:calendar-query>',
  ].join('\n');
}

function wallPartsInZone(utcMs: number, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const map: Record<string, number> = {};
  for (const part of dtf.formatToParts(new Date(utcMs))) {
    if (part.type !== 'literal') map[part.type] = Number.parseInt(part.value, 10);
  }
  return Date.UTC(
    map['year'] ?? 0,
    (map['month'] ?? 1) - 1,
    map['day'] ?? 1,
    map['hour'] ?? 0,
    map['minute'] ?? 0,
    map['second'] ?? 0,
  );
}

function resolveZoneWallToUtcIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  tzId: string,
): string {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  // Two-pass fixed-point step resolves DST boundaries accurately via Intl.DateTimeFormat.
  const firstGuessOffset = wallPartsInZone(wallAsUtc, tzId) - wallAsUtc;
  let candidate = wallAsUtc - firstGuessOffset;
  const secondOffset = wallPartsInZone(candidate, tzId) - candidate;
  candidate = wallAsUtc - secondOffset;
  return new Date(candidate).toISOString();
}

function parseIcsDateTime(raw: string, tzId?: string): { readonly iso: string; readonly tz: string } {
  const trimmed = raw.trim();
  const cleanTz = tzId?.replace(/^"(.*)"$/, '$1').trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/i.exec(trimmed);
  if (!m) {
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Unparseable iCalendar timestamp: ${raw}`);
    }
    return { iso: parsed.toISOString(), tz: cleanTz || 'UTC' };
  }
  const yyyy = Number.parseInt(m[1]!, 10);
  const mm = Number.parseInt(m[2]!, 10);
  const dd = Number.parseInt(m[3]!, 10);
  const hh = Number.parseInt(m[4] ?? '00', 10);
  const mi = Number.parseInt(m[5] ?? '00', 10);
  const ss = Number.parseInt(m[6] ?? '00', 10);
  const isUtc = Boolean(m[7]);

  if (isUtc) {
    return { iso: new Date(Date.UTC(yyyy, mm - 1, dd, hh, mi, ss)).toISOString(), tz: 'UTC' };
  }
  if (cleanTz) {
    try {
      return { iso: resolveZoneWallToUtcIso(yyyy, mm, dd, hh, mi, ss, cleanTz), tz: cleanTz };
    } catch {
      // Unknown TZID fallback preserves local clock without crashing sync
    }
  }
  return {
    iso: new Date(Date.UTC(yyyy, mm - 1, dd, hh, mi, ss)).toISOString(),
    tz: cleanTz || 'floating',
  };
}

/** Parses folded RFC 5545 iCalendar text and extracts VEVENT busy/free blocks in UTC ISO format. */
export function parseIcsEvents(icsText: string): AppleCalDavEvent[] {
  const unfolded = icsText.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);
  const events: AppleCalDavEvent[] = [];
  let current: { uid?: string; summary?: string; start?: string; end?: string; tz?: string; transp?: string } | null = null;
  let alarmDepth = 0;

  for (const line of lines) {
    const clean = line.trim();
    if (clean === 'BEGIN:VEVENT') {
      current = {};
      alarmDepth = 0;
      continue;
    }
    if (clean === 'END:VEVENT') {
      if (current?.uid && current.start && current.end) {
        events.push({
          uid: current.uid,
          summary: current.summary ?? 'Busy',
          startAt: current.start,
          endAt: current.end,
          tz: current.tz ?? 'UTC',
          busyStatus: current.transp === 'TRANSPARENT' ? 'free' : 'busy',
        });
      }
      current = null;
      alarmDepth = 0;
      continue;
    }
    if (!current) continue;
    if (clean === 'BEGIN:VALARM') {
      alarmDepth += 1;
      continue;
    }
    if (clean === 'END:VALARM') {
      alarmDepth = Math.max(0, alarmDepth - 1);
      continue;
    }
    // Nested VALARM blocks must not overwrite parent VEVENT SUMMARY/DTSTART/DTEND
    if (alarmDepth > 0) continue;

    const colonIdx = clean.indexOf(':');
    if (colonIdx === -1) continue;
    const left = clean.slice(0, colonIdx);
    const val = clean.slice(colonIdx + 1);
    const [prop, ...params] = left.split(';');
    const upperProp = (prop ?? '').toUpperCase();
    const tzParam = params
      .find((p) => p.toUpperCase().startsWith('TZID='))
      ?.slice(5)
      .replace(/^"(.*)"$/, '$1');

    if (upperProp === 'UID') current.uid = val.trim();
    else if (upperProp === 'SUMMARY') current.summary = val.replace(/\\,/g, ',').replace(/\\n/g, ' ').trim();
    else if (upperProp === 'TRANSP') current.transp = val.trim().toUpperCase();
    else if (upperProp === 'DTSTART') {
      const dt = parseIcsDateTime(val, tzParam);
      current.start = dt.iso;
      current.tz = dt.tz;
    } else if (upperProp === 'DTEND') {
      const dt = parseIcsDateTime(val, tzParam ?? current.tz);
      current.end = dt.iso;
    }
  }
  return events;
}

/** Normalizes Apple IMAP metadata (headers + plain text only; zero HTML/attachment blobs). */
export function mapAppleImapEnvelope(input: AppleImapMetadataInput): {
  readonly accountId: string;
  readonly messageId: string;
  readonly fromAddr: string;
  readonly toAddrs: string[];
  readonly subject: string;
  readonly date: string;
  readonly folder: string;
  readonly bodyText: string;
  readonly attachmentNames: string[];
} {
  return {
    accountId: input.accountId,
    messageId: input.messageId,
    fromAddr: input.fromAddr.toLowerCase().trim(),
    toAddrs: input.toAddrs.map((a) => a.toLowerCase().trim()).filter(Boolean),
    subject: input.subject.trim(),
    date: input.dateIso,
    folder: input.folder,
    bodyText: input.bodyText,
    attachmentNames: [...(input.attachmentNames ?? [])],
  };
}
