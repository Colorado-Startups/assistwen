// SPDX-License-Identifier: Apache-2.0
// Pure Voice Gate checks for drafted replies prior to Wax Seal approval.
// Zero node:* or DOM dependencies so Node, Browser HUD, and Workers share one gate.

import { addressOf } from '../classify/headers.ts';

export const DEFAULT_MAX_SENTENCES = 3;

export interface DraftVoiceInput {
  readonly subject?: string;
  readonly body: string;
  readonly to?: readonly string[];
  readonly cc?: readonly string[];
}

export interface VoiceGateOptions {
  readonly maxSentences?: number;
  readonly protectedAddresses?: readonly string[];
  readonly ownAddresses?: readonly string[];
  readonly initiativeKeywords?: readonly string[];
  readonly initiativesMd?: string;
  readonly minAlignmentScore?: number;
}

export type VoiceIssueCode =
  | 'em_dash'
  | 'en_dash'
  | 'sentence_budget'
  | 'protected_recipient'
  | 'internal_marker'
  | 'initiative_alignment';

export interface VoiceGateIssue {
  readonly code: VoiceIssueCode;
  readonly message: string;
}

export interface VoiceGateResult {
  readonly ok: boolean;
  readonly issues: readonly VoiceGateIssue[];
  readonly sentenceCount: number;
  readonly maxSentences: number;
  readonly matchedKeywords: readonly string[];
  readonly initiativeAlignmentScore: number;
  readonly leakedRecipients: readonly string[];
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'are', 'was',
  'will', 'have', 'has', 'not', 'but', 'all', 'can', 'our', 'out', 'per',
]);

function tokenizeKeywords(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const word of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length < 3 || STOP_WORDS.has(word) || seen.has(word)) continue;
    seen.add(word);
    out.push(word);
  }
  return out;
}

/** Counts prose sentences in a plain-text draft body, ignoring URLs, decimals, and common abbreviations. */
export function countSentences(body: string): number {
  const trimmed = body.trim();
  if (!trimmed) return 0;
  const normalized = trimmed
    .replace(/https?:\/\/\S+/gi, 'url')
    .replace(/\b(?:mr|mrs|ms|dr|prof|sr|jr|vs|etc|inc|ltd|e\.g|i\.e|a\.m|p\.m)\./gi, (m) => m.slice(0, -1))
    .replace(/(\d)\.(\d)/g, '$1$2');
  const parts = normalized
    .split(/[.!?]+(?:\s+|$)/)
    .map((s) => s.trim())
    .filter((s) => /[a-z0-9]/i.test(s));
  return parts.length > 0 ? parts.length : 1;
}

function collectKeywords(options: VoiceGateOptions): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const kw of options.initiativeKeywords ?? []) {
    const clean = kw.trim().toLowerCase();
    if (clean.length >= 2 && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  if (options.initiativesMd) {
    for (const kw of tokenizeKeywords(options.initiativesMd)) {
      if (!seen.has(kw)) {
        seen.add(kw);
        out.push(kw);
      }
    }
  }
  return out;
}

function findProtectedRecipientLeaks(draft: DraftVoiceInput, options: VoiceGateOptions): string[] {
  const protectedSet = new Set<string>();
  for (const raw of [...(options.protectedAddresses ?? []), ...(options.ownAddresses ?? [])]) {
    const addr = addressOf(raw);
    if (addr) protectedSet.add(addr);
  }
  const leaks: string[] = [];
  for (const raw of [...(draft.to ?? []), ...(draft.cc ?? [])]) {
    const addr = addressOf(raw);
    if (addr && protectedSet.has(addr) && !leaks.includes(addr)) leaks.push(addr);
  }
  return leaks;
}

function evaluateInitiativeAlignment(
  fullText: string,
  options: VoiceGateOptions,
): { readonly matchedKeywords: readonly string[]; readonly score: number } {
  const keywords = collectKeywords(options);
  const bodyTerms = new Set(tokenizeKeywords(fullText));
  const fullLower = fullText.toLowerCase();
  const matchedKeywords = keywords.filter((kw) => bodyTerms.has(kw) || fullLower.includes(kw));
  const score = keywords.length === 0 ? 1 : Number((matchedKeywords.length / keywords.length).toFixed(4));
  return { matchedKeywords, score };
}

/**
 * Validates a drafted email against Assistwen voice, recipient, leak, and initiative gates.
 */
export function checkDraftVoice(draft: DraftVoiceInput, options: VoiceGateOptions = {}): VoiceGateResult {
  const issues: VoiceGateIssue[] = [];
  const fullText = `${draft.subject ?? ''}\n${draft.body}`;

  if (fullText.includes('\u2014')) {
    issues.push({ code: 'em_dash', message: 'Draft contains a Unicode em dash (\\u2014).' });
  }
  if (fullText.includes(' \u2013 ')) {
    issues.push({ code: 'en_dash', message: 'Draft contains a spaced en dash.' });
  }

  const maxSentences =
    options.maxSentences !== undefined && Number.isFinite(options.maxSentences)
      ? Math.max(1, Math.floor(options.maxSentences))
      : DEFAULT_MAX_SENTENCES;
  const sentenceCount = countSentences(draft.body);
  if (sentenceCount > maxSentences) {
    issues.push({
      code: 'sentence_budget',
      message: `Draft has ${sentenceCount} sentences, exceeding max budget of ${maxSentences}.`,
    });
  }

  const leakedRecipients = findProtectedRecipientLeaks(draft, options);
  if (leakedRecipients.length > 0) {
    issues.push({
      code: 'protected_recipient',
      message: `Protected or own address(es) must not appear in to/cc: ${leakedRecipients.join(', ')}.`,
    });
  }
  if (/\[image:/i.test(fullText) || /Reference\//i.test(fullText)) {
    issues.push({ code: 'internal_marker', message: 'Draft contains internal leak markers ([image: or Reference/).' });
  }

  const { matchedKeywords, score: initiativeAlignmentScore } = evaluateInitiativeAlignment(fullText, options);
  if (
    options.minAlignmentScore !== undefined &&
    Number.isFinite(options.minAlignmentScore) &&
    collectKeywords(options).length > 0 &&
    initiativeAlignmentScore < options.minAlignmentScore
  ) {
    issues.push({
      code: 'initiative_alignment',
      message: `Initiative alignment score ${initiativeAlignmentScore} is below minimum ${options.minAlignmentScore}.`,
    });
  }

  return {
    ok: issues.length === 0,
    issues,
    sentenceCount,
    maxSentences,
    matchedKeywords,
    initiativeAlignmentScore,
    leakedRecipients,
  };
}
