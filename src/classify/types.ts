// SPDX-License-Identifier: Apache-2.0
// Shared classification, unsubscribe tier, and coach move type definitions.

export type SenderClass =
  | 'security' | 'marketing' | 'list'
  | 'transactional' | 'notification' | 'personal';

export type UnsubTier = 'A' | 'B' | 'C' | 'D';

type CoachMove =
  | 'yes' | 'no' | 'redirect' | 'delay' | 'delegate' | 'boundary';

export const COACH_MOVES: readonly CoachMove[] =
  ['yes', 'no', 'redirect', 'delay', 'delegate', 'boundary'] as const;

/** Lowercased header name -> value. Repeated headers are joined with '\n'. */
export type Headers = Readonly<Record<string, string>>;

export interface ClassifyInput {
  headers: Headers;
  subject: string;
  fromAddr: string;
  /** True when the owner has previously sent mail to this address, from any account. */
  ownerRepliedBefore?: boolean;
  /** Addresses the owner owns, lowercased. */
  ownAddresses: readonly string[];
}
