import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSendable, assertForwardTarget, isOwnAddress, type IdentityConfig,
} from '../src/identity.ts';

const CFG: IdentityConfig = {
  publicAddress: 'alias@example.com',
  protectedLogins: ['login@example.com'],
  ownAddresses: ['alias@example.com', 'login@example.com', 'legacy@example.com'],
  blockedAddresses: ['lookalike@example.com'],
  imapAccounts: [],
  neverUnsubscribe: [],
  spamFlagged: [],
  coaches: {},
};

test('sending as a protected login address is refused', () => {
  assert.throws(() => assertSendable('login@example.com', CFG), /never exposed/);
  assert.throws(() => assertSendable('LOGIN@EXAMPLE.COM', CFG), /never exposed/);
});

test('sending as the configured public alias is allowed', () => {
  assert.equal(assertSendable('alias@example.com', CFG), 'alias@example.com');
});

test('sending as a blocked lookalike address is refused', () => {
  assert.throws(() => assertSendable('lookalike@example.com', CFG), /blockedAddresses/);
});

test('forwarding must target the public address, not the protected login', () => {
  assert.equal(assertForwardTarget('alias@example.com', CFG), 'alias@example.com');
  assert.throws(() => assertForwardTarget('login@example.com', CFG), /Forwarding must target/);
});

test('ownAddresses and blockedAddresses stay distinct', () => {
  assert.ok(isOwnAddress('login@example.com', CFG));
  assert.ok(isOwnAddress('alias@example.com', CFG));
  assert.ok(!isOwnAddress('lookalike@example.com', CFG));
});
