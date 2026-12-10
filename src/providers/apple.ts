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
    (u.hostname !== 'caldav.icloud.com' && !u.hostname.endsWith('.caldav.icloud.com') && !u.hostname.endsWith('.icloud.com'))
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

function parseIcsDateTime(raw: string): { readonly iso: string; readonly tz: string } {
  const trimmed = raw.trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/i.exec(trimmed);
  if (!m) {
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Unparseable iCalendar timestamp: ${raw}`);
    }
    return { iso: parsed.toISOString(), tz: 'UTC' };
  }
  const [, yyyy, mm, dd, hh = '00', mi = '00', ss = '00', z] = m;
  const iso = `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}Z`;
  return { iso, tz: z ? 'UTC' : 'floating' };
}

/** Parses folded RFC 5545 iCalendar text and extracts VEVENT busy/free blocks. */
export function parseIcsEvents(icsText: string): AppleCalDavEvent[] {
  const unfolded = icsText.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);
  const events: AppleCalDavEvent[] = [];
  let current: { uid?: string; summary?: string; start?: string; end?: string; tz?: string; transp?: string } | null = null;

  for (const line of lines) {
    const clean = line.trim();
    if (clean === 'BEGIN:VEVENT') {
      current = {};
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
      continue;
    }
    if (!current) continue;
    const colonIdx = clean.indexOf(':');
    if (colonIdx === -1) continue;
    const left = clean.slice(0, colonIdx);
    const val = clean.slice(colonIdx + 1);
    const [prop, ...params] = left.split(';');
    const upperProp = (prop ?? '').toUpperCase();
    const tzParam = params.find((p) => p.toUpperCase().startsWith('TZID='))?.slice(5);

    if (upperProp === 'UID') current.uid = val.trim();
    else if (upperProp === 'SUMMARY') current.summary = val.replace(/\\,/g, ',').replace(/\\n/g, ' ').trim();
    else if (upperProp === 'TRANSP') current.transp = val.trim().toUpperCase();
    else if (upperProp === 'DTSTART') {
      const dt = parseIcsDateTime(val);
      current.start = dt.iso;
      current.tz = tzParam ?? dt.tz;
    } else if (upperProp === 'DTEND') {
      const dt = parseIcsDateTime(val);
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
