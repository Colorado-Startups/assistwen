// SPDX-License-Identifier: Apache-2.0
// Parses raw RFC 5322 email headers, addresses, registrable domains, and auth stamps.

import type { Headers } from './types.ts';

/** Parse a raw header block into a lowercased map, unfolding continuation lines. */
export function parseHeaders(raw: string): Headers {
  const out: Record<string, string> = {};
  const unfolded = raw.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const name = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    out[name] = name in out ? `${out[name]}\n${value}` : value;
  }
  return out;
}

export function headerPresent(h: Headers, name: string): boolean {
  const v = h[name.toLowerCase()];
  return typeof v === 'string' && v.length > 0;
}

/** The address inside a From/Sender header, lowercased. */
export function addressOf(value: string | undefined): string {
  if (!value) return '';
  const angle = value.match(/<([^>]+)>/);
  const raw = angle?.[1] ?? value;
  return raw.trim().toLowerCase();
}

export function domainOf(addr: string): string {
  const at = addr.lastIndexOf('@');
  return at === -1 ? '' : addr.slice(at + 1).toLowerCase();
}

/**
 * The registrable-ish suffix: last two labels. Enough to tell
 * subdomains belong to the same organisation without shipping a public-suffix list.
 */
export function orgDomain(host: string): string {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const twoLevelTlds = new Set(['co.uk', 'org.uk', 'ac.uk', 'co.jp', 'com.au', 'co.nz', 'com.br']);
  const lastTwo = parts.slice(-2).join('.');
  return twoLevelTlds.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo;
}

/**
 * Authentication-Results, earliest-first.
 * Forwarding degrades later stamps, so the earliest receiving provider stamp controls.
 */
export function earliestAuthResults(h: Headers): string {
  const v = h['authentication-results'];
  if (!v) return '';
  const all = v.split('\n');
  return (all[all.length - 1] ?? '').trim();
}

export function authPasses(authResults: string): boolean {
  return /\bdkim=pass\b/i.test(authResults) || /\bspf=pass\b/i.test(authResults);
}
