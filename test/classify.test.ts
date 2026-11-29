import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addressOf,
  authPasses,
  earliestAuthResults,
  orgDomain,
  parseHeaders,
} from '../src/classify/headers.ts';
import {
  applyBehaviouralSignal,
  classifySender,
} from '../src/classify/sender.ts';

const OWN_ADDRESSES = ['alex@example.com', 'alex+work@example.com'] as const;

describe('headers utilities', () => {
  it('parses unfolded and repeated headers into a lowercased map', () => {
    const raw = [
      'From: "Alex Morgan" <Alex@Example.COM>',
      'Subject: Hello',
      ' folded line',
      'Authentication-Results: mx2.example.com; dkim=fail',
      'Authentication-Results: mx1.example.com; dkim=pass',
    ].join('\r\n');

    const headers = parseHeaders(raw);
    assert.equal(headers['from'], '"Alex Morgan" <Alex@Example.COM>');
    assert.equal(headers['subject'], 'Hello folded line');
    assert.equal(
      earliestAuthResults(headers),
      'mx1.example.com; dkim=pass',
    );
    assert.equal(authPasses(earliestAuthResults(headers)), true);
  });

  it('extracts lowercased email addresses and registrable org domains', () => {
    assert.equal(addressOf('Example Team <Team@Example.COM>'), 'team@example.com');
    assert.equal(addressOf('direct@example.org'), 'direct@example.org');
    assert.equal(addressOf(undefined), '');

    assert.equal(orgDomain('mail.sub.example.com.'), 'example.com');
    assert.equal(orgDomain('alerts.example.co.uk'), 'example.co.uk');
    assert.equal(orgDomain('example.org'), 'example.org');
  });
});

describe('classifySender six-rule cascade', () => {
  it('1. classifies security notices with Auto-Submitted and no List-Unsubscribe', () => {
    const cls = classifySender({
      headers: {
        'auto-submitted': 'auto-generated',
        to: 'alex@example.com',
      },
      subject: 'Your one-time verification code',
      fromAddr: 'accounts@example.org',
      ownAddresses: OWN_ADDRESSES,
    });
    assert.equal(cls, 'security');
  });

  it('2. classifies RFC 8058 one-click List-Unsubscribe as marketing', () => {
    const cls = classifySender({
      headers: {
        'list-unsubscribe': '<https://news.example.org/unsub>',
        'list-unsubscribe-post': 'List-Unsubscribe=One-Click',
        'list-id': '<updates.example.org>',
      },
      subject: 'Weekly product update',
      fromAddr: 'news@example.org',
      ownAddresses: OWN_ADDRESSES,
    });
    assert.equal(cls, 'marketing');
  });

  it('3. classifies List-Id without one-click Post as list', () => {
    const cls = classifySender({
      headers: {
        'list-id': '<engineering.lists.example.org>',
        'list-unsubscribe': '<mailto:leave@example.org>',
      },
      subject: 'RFC discussion thread',
      fromAddr: 'eng@example.org',
      ownAddresses: OWN_ADDRESSES,
    });
    assert.equal(cls, 'list');
  });

  it('4. classifies transactional local-parts or auto-submitted receipts as transactional', () => {
    const cls = classifySender({
      headers: {
        to: 'alex@example.com',
      },
      subject: 'Order 1042 confirmed',
      fromAddr: 'receipts@example.org',
      ownAddresses: OWN_ADDRESSES,
    });
    assert.equal(cls, 'transactional');
  });

  it('treats remaining List-Unsubscribe mail without List-Id as marketing', () => {
    const cls = classifySender({
      headers: {
        'list-unsubscribe': '<https://promo.example.org/unsubscribe>',
      },
      subject: 'Spring catalog',
      fromAddr: 'hello@example.org',
      ownAddresses: OWN_ADDRESSES,
    });
    assert.equal(cls, 'marketing');
  });

  it('5. classifies bulk precedence or indirect mail as notification', () => {
    const bulkCls = classifySender({
      headers: {
        precedence: 'bulk',
        to: 'alex@example.com',
      },
      subject: 'Workspace digest',
      fromAddr: 'digest@example.org',
      ownAddresses: OWN_ADDRESSES,
    });
    assert.equal(bulkCls, 'notification');

    const mismatchedReplyTo = classifySender({
      headers: {
        to: 'alex@example.com',
        'reply-to': 'bounce@example.org',
      },
      subject: 'Ticket updated',
      fromAddr: 'bot@example.org',
      ownAddresses: OWN_ADDRESSES,
    });
    assert.equal(mismatchedReplyTo, 'notification');
  });

  it('6. classifies direct human mail addressed to the owner as personal', () => {
    const cls = classifySender({
      headers: {
        'auto-submitted': 'no',
        to: 'Jordan <jordan@example.org>',
        cc: 'Alex <Alex+Work@Example.com>',
        'reply-to': 'sam@example.net',
      },
      subject: 'Coffee next Tuesday?',
      fromAddr: 'sam@example.net',
      ownAddresses: OWN_ADDRESSES,
    });
    assert.equal(cls, 'personal');
  });
});

describe('applyBehaviouralSignal', () => {
  it('promotes notification and transactional senders when the owner replied before', () => {
    assert.equal(applyBehaviouralSignal('notification', true), 'personal');
    assert.equal(applyBehaviouralSignal('transactional', true), 'personal');
    assert.equal(applyBehaviouralSignal('marketing', true), 'marketing');
    assert.equal(applyBehaviouralSignal('security', true), 'security');
    assert.equal(applyBehaviouralSignal('notification', false), 'notification');
  });
});
