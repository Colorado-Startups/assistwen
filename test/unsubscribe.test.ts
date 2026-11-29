import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHeaders } from '../src/classify/headers.ts';
import { resolveUnsubscribe } from '../src/classify/unsubscribe.ts';

const GOOD_AUTH = 'Authentication-Results: mx.example.com; spf=pass dkim=pass\r\n';
const r = (raw: string, from: string, opts = {}) => resolveUnsubscribe(parseHeaders(raw), from, opts);

test('tier A: one-click with an aligned host is automatable', () => {
  const res = r(GOOD_AUTH +
    'List-Unsubscribe: <https://mail.example.org/u/abc>\r\n' +
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    'news@mail.example.org');
  assert.equal(res.tier, 'A');
  assert.equal(res.automatable, true);
  assert.equal(res.target, 'https://mail.example.org/u/abc');
});

test('tier B: mailto with an aligned host is automatable', () => {
  const res = r(GOOD_AUTH + 'List-Unsubscribe: <mailto:unsub@mail.example.org?subject=off>',
    'news@mail.example.org');
  assert.equal(res.tier, 'B');
  assert.equal(res.automatable, true);
});

test('tier C: https without one-click is never auto-clicked', () => {
  const res = r(GOOD_AUTH + 'List-Unsubscribe: <https://mail.example.org/u/abc>',
    'news@mail.example.org');
  assert.equal(res.tier, 'C');
  assert.equal(res.automatable, false);
});

test('tier D: no List-Unsubscribe header', () => {
  assert.equal(r(GOOD_AUTH + 'From: x@example.com', 'x@example.com').tier, 'D');
});

test('gate: hostile unsubscribe host unrelated to sender org is refused', () => {
  const res = r(GOOD_AUTH +
    'List-Unsubscribe: <https://evil.example.net/harvest?u=owner>\r\n' +
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    'newsletter@legit.example.org');
  assert.equal(res.automatable, false);
  assert.equal(res.tier, 'C');
  assert.match(res.reason, /unrelated to sender org/);
});

test('gate: failed authentication blocks automation', () => {
  const res = r('Authentication-Results: mx.example.com; spf=fail dkim=fail\r\n' +
    'List-Unsubscribe: <https://bulk.example.com/u>\r\n' +
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    'x@bulk.example.com');
  assert.equal(res.tier, 'D');
  assert.equal(res.automatable, false);
});

test('missing auth header is allowed because forwarding strips headers', () => {
  const res = r('List-Unsubscribe: <https://mail.example.org/u/abc>\r\n' +
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    'news@mail.example.org');
  assert.equal(res.tier, 'A');
});

test('subdomain senders align with their organisation', () => {
  const res = r(GOOD_AUTH +
    'List-Unsubscribe: <https://example.org/unsub>\r\n' +
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    'team@mail.example.org');
  assert.equal(res.tier, 'A');
});

test('configured neverUnsubscribe senders are never unsubscribed', () => {
  const res = r(GOOD_AUTH +
    'List-Unsubscribe: <https://example.org/unsub>\r\n' +
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    'notice@example.org',
    { neverUnsubscribe: ['notice@example.org'] });
  assert.equal(res.tier, 'D');
  assert.equal(res.automatable, false);
  assert.match(res.reason, /never-unsubscribe/);
});

test('configured spamFlagged senders are refused even with valid headers', () => {
  const res = r(GOOD_AUTH +
    'List-Unsubscribe: <https://spam.example.net/u>\r\n' +
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    'ads@spam.example.net',
    { spamFlagged: ['ads@spam.example.net'] });
  assert.equal(res.tier, 'D');
  assert.equal(res.automatable, false);
  assert.match(res.reason, /spam-flagged/);
});
