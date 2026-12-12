// SPDX-License-Identifier: Apache-2.0
// Detects which legacy provider forwarded an incoming message before reaching the owner.

/** Detect which legacy provider forwarded a message before landing in `accountId`. */
export function detectOrigin(
  h: Record<string, string>,
  accountId: string,
  legacyPatterns: readonly { origin: string; domains: RegExp; received: RegExp }[] = DEFAULT_LEGACY_ORIGIN_PATTERNS,
): string {
  const recipients = `${h['to'] ?? ''} ${h['cc'] ?? ''} ${h['delivered-to'] ?? ''} ${h['x-forwarded-to'] ?? ''}`.toLowerCase();
  for (const p of legacyPatterns) {
    if (p.domains.test(recipients)) return p.origin;
  }
  const received = (h['received'] ?? '').toLowerCase();
  for (const p of legacyPatterns) {
    if (p.received.test(received)) return p.origin;
  }
  return `via:${accountId}`;
}

const DEFAULT_LEGACY_ORIGIN_PATTERNS = [
  { origin: 'via:gmail', domains: /@gmail\.com/, received: /google\.com|googlemail\.com/ },
  { origin: 'via:outlook', domains: /@outlook\.com|@hotmail\.com|@live\.com/, received: /outlook\.com|protection\.outlook\.com/ },
] as const;
