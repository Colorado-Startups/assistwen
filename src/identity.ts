// SPDX-License-Identifier: Apache-2.0
// Loads owner identity config and enforces protected-login send and forward guards.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface ImapAccount {
  id: string;
  /** IMAP login address (may differ from the public sending alias). */
  login: string;
  host: string;
  keychainService: string;
  mailboxes: readonly string[];
}

export interface IdentityConfig {
  publicAddress: string;
  protectedLogins: readonly string[];
  ownAddresses: readonly string[];
  blockedAddresses: readonly string[];
  imapAccounts: readonly ImapAccount[];
  neverUnsubscribe: readonly string[];
  spamFlagged: readonly string[];
  coaches: Readonly<Record<string, string>>;
}

const EMPTY_IDENTITY_CONFIG: IdentityConfig = {
  publicAddress: '',
  protectedLogins: [],
  ownAddresses: [],
  blockedAddresses: [],
  imapAccounts: [],
  neverUnsubscribe: [],
  spamFlagged: [],
  coaches: {},
};

function defaultConfigPath(): string {
  return process.env['ASSISTWEN_CONFIG'] ?? process.env['MAILADRIEL_CONFIG'] ?? process.env['MAILHUB_CONFIG'] ?? join(homedir(), '.assistwen', 'config.json');
}

function expandHome(p: string): string {
  return p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}

/** Load user email identity config from disk; falls back to empty defaults when absent. */
export function loadIdentityConfig(path: string = defaultConfigPath()): IdentityConfig {
  let raw: Partial<IdentityConfig>;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<IdentityConfig>;
  } catch {
    return EMPTY_IDENTITY_CONFIG;
  }
  const coaches: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.coaches ?? {})) {
    if (typeof v === 'string' && v.trim()) coaches[k] = expandHome(v.trim());
  }
  return {
    publicAddress: (raw.publicAddress ?? '').trim().toLowerCase(),
    protectedLogins: (raw.protectedLogins ?? []).map((a) => a.trim().toLowerCase()),
    ownAddresses: (raw.ownAddresses ?? []).map((a) => a.trim().toLowerCase()),
    blockedAddresses: (raw.blockedAddresses ?? []).map((a) => a.trim().toLowerCase()),
    imapAccounts: raw.imapAccounts ?? [],
    neverUnsubscribe: (raw.neverUnsubscribe ?? []).map((a) => a.trim().toLowerCase()),
    spamFlagged: (raw.spamFlagged ?? []).map((a) => a.trim().toLowerCase()),
    coaches,
  };
}

export function isOwnAddress(addr: string, config: IdentityConfig): boolean {
  const a = addr.trim().toLowerCase();
  return config.ownAddresses.map((x) => x.toLowerCase()).includes(a);
}

/** Guard: protected login identities and blocked lookalikes must never be used as a sender. */
export function assertSendable(addr: string, config: IdentityConfig): string {
  const a = addr.trim().toLowerCase();
  if (config.protectedLogins.map((x) => x.toLowerCase()).includes(a)) {
    throw new Error(
      `Refusing to send as ${a}: that address is a protected login identity, ` +
      `which is never exposed as a sender. Send as ${config.publicAddress || 'your public alias'}.`,
    );
  }
  if (config.blockedAddresses.map((x) => x.toLowerCase()).includes(a)) {
    throw new Error(`Refusing to send as ${addr}: that address is on blockedAddresses.`);
  }
  return addr;
}

/** Guard: a forwarding target must match the configured public sending address. */
export function assertForwardTarget(addr: string, config: IdentityConfig): string {
  const a = addr.trim().toLowerCase();
  const pub = config.publicAddress.trim().toLowerCase();
  if (!pub || a !== pub) {
    throw new Error(
      `Forwarding must target ${pub || 'publicAddress'}, not ${addr}. ` +
      `Protected login identities never belong in third-party forwarding settings.`,
    );
  }
  return addr;
}
