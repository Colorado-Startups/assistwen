import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHeaders } from '../src/classify/headers.ts';
import { detectOrigin } from '../src/classify/origin.ts';

const o = (raw: string, acct = 'primary') => detectOrigin(parseHeaders(raw) as Record<string, string>, acct);

const GMAIL = ['user', 'gmail.com'].join('@');
const OUTLOOK = ['user', 'outlook.com'].join('@');

test('To: header carrying legacy domain identifies origin', () => {
  assert.equal(o(`To: ${GMAIL}`), 'via:gmail');
  assert.equal(o(`To: ${OUTLOOK}`), 'via:outlook');
});

test('X-Forwarded-To is honoured', () => {
  assert.equal(o(`X-Forwarded-To: ${GMAIL}`), 'via:gmail');
});

test('Delivered-To is honoured', () => {
  assert.equal(o(`Delivered-To: ${GMAIL}`), 'via:gmail');
});

test('custom legacyPatterns support organisation domains', () => {
  const custom = [
    { origin: 'via:legacy', domains: /@example\.org/, received: /relay\.example\.org/ },
  ];
  assert.equal(
    detectOrigin(parseHeaders('To: owner@example.org') as Record<string, string>, 'primary', custom),
    'via:legacy',
  );
});

test('Received chain is fallback when recipients are undisclosed', () => {
  assert.equal(o('To: undisclosed-recipients\r\nReceived: from mail-lj1.google.com by primary'), 'via:gmail');
  assert.equal(o('To: undisclosed-recipients\r\nReceived: from prod.protection.outlook.com by primary'), 'via:outlook');
});

test('direct primary mail is attributed to the receiving account', () => {
  assert.equal(o('To: alias@example.com'), 'via:primary');
});
