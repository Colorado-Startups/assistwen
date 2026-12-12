// SPDX-License-Identifier: Apache-2.0
// Six-rule sender classifier plus behavioral promotion for prior owner replies.

import type { ClassifyInput, SenderClass } from './types.ts';
import { headerPresent, addressOf } from './headers.ts';

const SECURITY_SUBJECT =
  /\b(verif(y|ication)|sign[- ]?in|log[- ]?in|passcode|one[- ]?time|password|2fa|two[- ]factor|security alert|suspicious activity|recovery code)\b/i;

const TRANSACTIONAL_LOCALPART =
  /^(no-?reply|do-?not-?reply|receipts?|orders?|billing|invoices?|statements?|confirmations?|notifications?)\b/i;

const AUTO_GENERATED = /auto-(generated|replied|notified)/i;

/**
 * Six rules, first match wins. DMARC alignment is intentionally omitted because
 * mail forwarding alters SPF/DKIM alignment on legitimate messages.
 */
export function classifySender(input: ClassifyInput): SenderClass {
  const { headers: h, subject, fromAddr } = input;

  const hasUnsub = headerPresent(h, 'list-unsubscribe');
  const hasAutoSubmitted =
    headerPresent(h, 'auto-submitted') && !/^no$/i.test(h['auto-submitted']!.trim());
  const localPart = fromAddr.split('@')[0] ?? '';

  // 1. security: never auto-archive, never unsubscribe
  if (hasAutoSubmitted && !hasUnsub && SECURITY_SUBJECT.test(subject)) return 'security';

  // 2. marketing: RFC 8058 one-click is the strongest single tell
  const post = h['list-unsubscribe-post'];
  if (hasUnsub && post && /list-unsubscribe\s*=\s*one-click/i.test(post)) return 'marketing';

  // 3. list: high precision, low recall
  if (headerPresent(h, 'list-id')) return 'list';

  // 4. transactional: receipts and confirmations; candidates for Records
  if ((hasAutoSubmitted || TRANSACTIONAL_LOCALPART.test(localPart)) && !hasUnsub) {
    return 'transactional';
  }

  // Any remaining List-Unsubscribe without one-click is bulk marketing.
  if (hasUnsub) return 'marketing';

  // 5. notification: machine-sent, nothing owed
  const precedence = h['precedence'] ?? '';
  if ((hasAutoSubmitted && AUTO_GENERATED.test(h['auto-submitted'] ?? '')) ||
      /\b(bulk|list|junk)\b/i.test(precedence)) {
    return 'notification';
  }

  // 6. personal: a human sender addressed directly to the owner
  const replyTo = addressOf(h['reply-to']);
  const replyToClean = replyTo === '' || replyTo === fromAddr;
  const recipients = `${h['to'] ?? ''} ${h['cc'] ?? ''}`.toLowerCase();
  const addressedToOwner = input.ownAddresses.some((a) => recipients.includes(a.toLowerCase()));

  if (!hasAutoSubmitted && replyToClean && addressedToOwner) return 'personal';

  return 'notification';
}

/**
 * The owner having replied to this sender before is strong evidence they are a
 * real human, computed across Sent folders in all indexed accounts.
 */
export function applyBehaviouralSignal(
  cls: SenderClass,
  ownerRepliedBefore: boolean,
): SenderClass {
  if (!ownerRepliedBefore) return cls;
  if (cls === 'notification' || cls === 'transactional') return 'personal';
  return cls;
}
