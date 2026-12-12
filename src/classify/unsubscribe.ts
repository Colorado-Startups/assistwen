// SPDX-License-Identifier: Apache-2.0
// Two-part unsubscribe safety gate verifying auth stamps and organizational domain alignment.

import type { Headers, UnsubTier } from './types.ts';
import { domainOf, orgDomain, earliestAuthResults, authPasses } from './headers.ts';

/** Configure exclusions in ~/.assistwen/config.json rather than hardcoding addresses in source. */
const DEFAULT_NEVER_UNSUBSCRIBE: readonly string[] = [];
const DEFAULT_SPAM_FLAGGED: readonly string[] = [];

interface UnsubResolution {
  tier: UnsubTier;
  /** Set only for A (https POST) or B (mailto). */
  target?: string;
  reason: string;
  /** True only when the app may act without opening a browser. */
  automatable: boolean;
}

function parseListUnsubscribe(value: string | undefined): { https: string[]; mailto: string[] } {
  const https: string[] = [];
  const mailto: string[] = [];
  if (!value) return { https, mailto };
  for (const m of value.matchAll(/<([^>]+)>/g)) {
    const uri = (m[1] ?? '').trim();
    if (/^https:\/\//i.test(uri)) https.push(uri);
    else if (/^mailto:/i.test(uri)) mailto.push(uri);
  }
  return { https, mailto };
}

/**
 * Resolve how (and whether) to unsubscribe from one message.
 * Tier A and B are automatable only behind the two-part gate: sender auth and host alignment.
 */
export function resolveUnsubscribe(
  headers: Headers,
  fromAddr: string,
  opts: { neverUnsubscribe?: readonly string[]; spamFlagged?: readonly string[] } = {},
): UnsubResolution {
  const addr = fromAddr.toLowerCase();
  const never = (opts.neverUnsubscribe ?? DEFAULT_NEVER_UNSUBSCRIBE).map((a) => a.toLowerCase());
  const spam = (opts.spamFlagged ?? DEFAULT_SPAM_FLAGGED).map((a) => a.toLowerCase());

  if (spam.includes(addr)) {
    return { tier: 'D', reason: 'sender is spam-flagged; never touch its links', automatable: false };
  }
  if (never.includes(addr)) {
    return { tier: 'D', reason: 'sender is on the never-unsubscribe list', automatable: false };
  }

  const raw = headers['list-unsubscribe'];
  if (!raw) {
    return { tier: 'D', reason: 'no List-Unsubscribe header', automatable: false };
  }

  const auth = earliestAuthResults(headers);
  const authOk = authPasses(auth);
  // Missing auth header is not a failure because forwarding often strips headers.
  const authMissing = auth === '';
  if (!authOk && !authMissing) {
    return { tier: 'D', reason: `sender failed authentication (${auth.slice(0, 80)})`, automatable: false };
  }

  const { https, mailto } = parseListUnsubscribe(raw);
  const fromOrg = orgDomain(domainOf(addr));

  const post = headers['list-unsubscribe-post'];
  const oneClick = !!post && /list-unsubscribe\s*=\s*one-click/i.test(post);

  if (oneClick && https.length > 0) {
    const url = https[0]!;
    const host = orgDomain(new URL(url).hostname);
    if (host !== fromOrg) {
      return {
        tier: 'C',
        target: url,
        reason: `one-click host ${host} is unrelated to sender org ${fromOrg}; needs a human`,
        automatable: false,
      };
    }
    return { tier: 'A', target: url, reason: 'RFC 8058 one-click, host aligned with sender', automatable: true };
  }

  if (mailto.length > 0) {
    const m = mailto[0]!;
    const host = orgDomain(domainOf(m.replace(/^mailto:/i, '').split('?')[0] ?? ''));
    if (host !== fromOrg) {
      return {
        tier: 'C',
        target: m,
        reason: `mailto host ${host} is unrelated to sender org ${fromOrg}; needs a human`,
        automatable: false,
      };
    }
    return { tier: 'B', target: m, reason: 'mailto unsubscribe, host aligned with sender', automatable: true };
  }

  if (https.length > 0) {
    return {
      tier: 'C',
      target: https[0]!,
      reason: 'https without one-click; a bare GET may be a read confirmation',
      automatable: false,
    };
  }

  return { tier: 'D', reason: 'List-Unsubscribe present but unparseable', automatable: false };
}
