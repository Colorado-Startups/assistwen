// SPDX-License-Identifier: Apache-2.0
// Drive Scroll Compass: metadata ranking, attachment transport sizing,
// and External-Recipient Leak Warning before Wax Seal release.

export interface ScrollManifest {
  readonly fileId: string;
  readonly provider: 'google' | 'onedrive' | 'icloud' | 'local';
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly modifiedAt: string;
  readonly webUrl?: string;
  readonly sharedExternal: boolean;
}

export interface RankedScroll {
  readonly scroll: ScrollManifest;
  readonly score: number;
  readonly matchedKeywords: string[];
  readonly policy: 'inline' | 'upload_session' | 'share_link';
}

export interface ExternalLeakCheck {
  readonly isExternalLeak: boolean;
  readonly externalRecipients: string[];
  readonly externalDomains: string[];
  readonly warning: string | null;
}

export const SCROLL_INLINE_BYTES = 3 * 1024 * 1024;
export const SCROLL_UPLOAD_MAX_BYTES = 150 * 1024 * 1024;

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3),
  );
}

/** Selects the safest attachment transport strategy based on file size. */
export function classifyAttachmentPolicy(sizeBytes: number): 'inline' | 'upload_session' | 'share_link' {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
    throw new Error('Scroll sizeBytes must be non-negative');
  }
  if (sizeBytes <= SCROLL_INLINE_BYTES) return 'inline';
  if (sizeBytes <= SCROLL_UPLOAD_MAX_BYTES) return 'upload_session';
  return 'share_link';
}

/** Ranks recent Drive scroll manifests by thread keyword match and modification recency. */
export function rankScrollCandidates(
  scrolls: readonly ScrollManifest[],
  context: { readonly subject: string; readonly bodyText: string; readonly nowIso?: string },
  limit = 5,
): RankedScroll[] {
  const queryTerms = tokenize(`${context.subject} ${context.bodyText}`);
  const nowMs = Date.parse(context.nowIso ?? '2026-12-10T20:00:00Z');

  return scrolls
    .map((scroll) => {
      const nameTerms = tokenize(scroll.name);
      const matchedKeywords = [...nameTerms].filter((t) => queryTerms.has(t));
      const modMs = Date.parse(scroll.modifiedAt);
      const ageHours = Number.isFinite(modMs) && Number.isFinite(nowMs)
        ? Math.max(0, (nowMs - modMs) / 3_600_000)
        : 720;
      const recencyScore = Math.max(0, 40 - Math.min(40, Math.round(ageHours / 6)));
      const score = matchedKeywords.length * 30 + recencyScore;
      return {
        scroll,
        score,
        matchedKeywords,
        policy: classifyAttachmentPolicy(scroll.sizeBytes),
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, limit));
}

function domainOf(addr: string): string {
  const at = addr.trim().toLowerCase().lastIndexOf('@');
  return at === -1 ? '' : addr.trim().toLowerCase().slice(at + 1);
}

function sameOrgDomain(domain: string, ownerOrgDomain: string): boolean {
  const org = ownerOrgDomain.trim().toLowerCase();
  if (!domain || !org) return false;
  return domain === org || domain.endsWith(`.${org}`);
}

/** Checks whether attaching a scroll to the given recipients risks an external-domain leak. */
export function detectExternalRecipientLeak(
  scroll: ScrollManifest,
  recipientAddrs: readonly string[],
  ownerOrgDomain: string,
): ExternalLeakCheck {
  const externalRecipients: string[] = [];
  const domainSet = new Set<string>();

  for (const addr of recipientAddrs) {
    const dom = domainOf(addr);
    if (!dom) continue;
    if (!sameOrgDomain(dom, ownerOrgDomain)) {
      externalRecipients.push(addr.trim().toLowerCase());
      domainSet.add(dom);
    }
  }

  const externalDomains = [...domainSet];
  if (externalRecipients.length === 0) {
    return { isExternalLeak: false, externalRecipients: [], externalDomains: [], warning: null };
  }

  const scopeNote = scroll.sharedExternal
    ? 'externally shared scroll'
    : 'internal scroll addressed to external recipient(s)';
  return {
    isExternalLeak: true,
    externalRecipients,
    externalDomains,
    warning: `External-Recipient Leak Warning: attaching ${scopeNote} "${scroll.name}" to ${externalDomains.join(', ')}. Confirm in Wax Seal before sending.`,
  };
}
