// SPDX-License-Identifier: Apache-2.0
// Drive Scroll Compass: metadata ranking, attachment transport sizing,
// and External-Recipient Leak Warning before Wax Seal release.
import { addressOf, domainOf } from '../classify/headers.ts';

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
  readonly isIwork: boolean;
}

export type IworkKind = 'pages' | 'numbers' | 'key';

export interface ExternalLeakCheck {
  readonly isExternalLeak: boolean;
  readonly externalRecipients: string[];
  readonly externalDomains: string[];
  readonly warning: string | null;
}

export const SCROLL_INLINE_BYTES = 3 * 1024 * 1024;
export const SCROLL_UPLOAD_MAX_BYTES = 150 * 1024 * 1024;
export const IWORK_QUERY_BOOST = 12;

const IWORK_QUERY_TERMS: Readonly<Record<IworkKind, readonly string[]>> = {
  pages: ['doc', 'docs', 'document', 'documents', 'memo', 'letter', 'report', 'pages', 'iwork'],
  numbers: ['sheet', 'sheets', 'spreadsheet', 'spreadsheets', 'budget', 'table', 'numbers', 'iwork'],
  key: ['deck', 'decks', 'slide', 'slides', 'presentation', 'keynote', 'key', 'iwork'],
};

function iworkKindOf(scroll: Pick<ScrollManifest, 'name'> & { readonly mimeType?: string }): IworkKind | null {
  const lower = scroll.name.trim().toLowerCase();
  if (lower.endsWith('.pages')) return 'pages';
  if (lower.endsWith('.numbers')) return 'numbers';
  if (lower.endsWith('.key')) return 'key';
  const mime = (scroll.mimeType ?? '').trim().toLowerCase();
  if (mime.includes('apple.pages') || mime.includes('iwork-pages')) return 'pages';
  if (mime.includes('apple.numbers') || mime.includes('iwork-numbers')) return 'numbers';
  if (mime.includes('apple.keynote') || mime.includes('iwork-keynote')) return 'key';
  return null;
}

/** Returns true when a Drive scroll is an Apple iWork file (.pages, .numbers, .key). */
export function isIworkScroll(scroll: Pick<ScrollManifest, 'name'> & { readonly mimeType?: string }): boolean {
  return iworkKindOf(scroll) !== null;
}

const SCROLL_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'your', 'our', 'please', 'send',
  'are', 'was', 'were', 'has', 'have', 'had', 'can', 'will', 'not', 'but', 'you',
  'all', 'new', 'one', 'out', 'get', 'see', 'about', 'into', 'here', 'there',
]);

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

/** Ranks recent Drive scroll manifests by thread keyword match, iWork intent boost, and recency. */
export function rankScrollCandidates(
  scrolls: readonly ScrollManifest[],
  context: { readonly subject: string; readonly bodyText: string; readonly nowIso?: string },
  limit = 5,
): RankedScroll[] {
  const queryTerms = tokenize(`${context.subject} ${context.bodyText}`);
  const nowMs = context.nowIso ? Date.parse(context.nowIso) : Date.now();

  return scrolls
    .map((scroll) => {
      const nameTerms = tokenize(scroll.name);
      const matchedKeywords = [...nameTerms].filter((t) => queryTerms.has(t) && !SCROLL_STOP_WORDS.has(t));
      const modMs = Date.parse(scroll.modifiedAt);
      const ageHours = Number.isFinite(modMs) && Number.isFinite(nowMs)
        ? Math.max(0, (nowMs - modMs) / 3_600_000)
        : 720;
      const recencyScore = Math.max(0, 40 - Math.min(40, Math.round(ageHours / 6)));
      const iworkKind = iworkKindOf(scroll);
      const iworkBoost = iworkKind && IWORK_QUERY_TERMS[iworkKind].some((t) => queryTerms.has(t))
        ? IWORK_QUERY_BOOST
        : 0;
      const score = matchedKeywords.length * 100 + recencyScore + iworkBoost;
      return {
        scroll,
        score,
        matchedKeywords,
        policy: classifyAttachmentPolicy(scroll.sizeBytes),
        isIwork: iworkKind !== null,
      };
    })
    .sort((a, b) => b.matchedKeywords.length - a.matchedKeywords.length || b.score - a.score)
    .slice(0, Math.max(1, limit));
}

function sameOrgDomain(domain: string, ownerOrgDomain: string): boolean {
  const org = ownerOrgDomain.trim().toLowerCase();
  if (!domain || !org) return false;
  return domain === org || domain.endsWith(`.${org}`);
}

/** Checks whether attaching a scroll to raw/display-name recipients risks an external-domain leak. */
export function detectExternalRecipientLeak(
  scroll: ScrollManifest,
  recipientAddrs: readonly string[],
  ownerOrgDomain: string,
): ExternalLeakCheck {
  const externalRecipients: string[] = [];
  const domainSet = new Set<string>();

  for (const rawAddr of recipientAddrs) {
    const cleanAddr = addressOf(rawAddr);
    const dom = domainOf(cleanAddr);
    if (!dom) continue;
    if (!sameOrgDomain(dom, ownerOrgDomain)) {
      externalRecipients.push(cleanAddr);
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
