import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asLiteral } from '../src/compose/applescript.ts';
import type { IdentityConfig } from '../src/identity.ts';

const CFG: IdentityConfig = {
  publicAddress: 'alias@example.com',
  protectedLogins: ['login@example.com'],
  ownAddresses: ['alias@example.com', 'login@example.com'],
  blockedAddresses: ['lookalike@example.com'],
  imapAccounts: [],
  neverUnsubscribe: [],
  spamFlagged: [],
  coaches: {},
};

test('asLiteral escapes quotes so a subject cannot break out of the string', () => {
  assert.equal(asLiteral('say "hi"'), '"say \\"hi\\""');
});

test('asLiteral escapes backslashes before quotes', () => {
  assert.equal(asLiteral('a\\b'), '"a\\\\b"');
  assert.equal(asLiteral('a\\"b'), '"a\\\\\\"b"');
});

test('asLiteral neutralises newlines', () => {
  assert.equal(asLiteral('line1\nline2'), '"line1\\nline2"');
  assert.equal(asLiteral('line1\r\nline2'), '"line1\\nline2"');
});

test('a hostile subject cannot inject AppleScript', () => {
  const hostile = '"\nend tell\ntell application "Finder" to delete every item\ntell application "Mail"\nset x to "';
  const lit = asLiteral(hostile);
  assert.ok(!/\n/.test(lit), 'no literal newline may survive escaping');
  const inner = lit.slice(1, -1);
  assert.equal(inner.match(/(?<!\\)"/g), null, 'no unescaped quote may survive');
});

test('empty and unicode input are handled', () => {
  assert.equal(asLiteral(''), '""');
  assert.equal(asLiteral('café and tea'), '"café and tea"');
});

test('replyViaMail refuses to send as a protected login before touching Mail', async () => {
  const { replyViaMail } = await import('../src/compose/applescript.ts');
  await assert.rejects(
    () => replyViaMail({ messageId: '<a@x>', body: 'hi', sender: 'login@example.com' }, CFG),
    /never exposed/,
  );
});
