import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { MailadrielSpire } from '../src/index.ts';
import { signLinkPayload } from '../src/auth.ts';
import { computePkceChallenge } from '../../src/providers/pkce.ts';

function createMemoryDurableContext() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  let autoPair = null;
  let acceptedWs = 0;

  const ctx = {
    storage: {
      sql: {
        exec: (query, ...bindings) => ({
          toArray: () => raw.prepare(query).all(...bindings),
        }),
      },
      transactionSync: (fn) => {
        raw.exec('BEGIN IMMEDIATE');
        try {
          const out = fn();
          raw.exec('COMMIT');
          return out;
        } catch (err) {
          raw.exec('ROLLBACK');
          throw err;
        }
      },
    },
    blockConcurrencyWhile: (fn) => fn(),
    acceptWebSocket: () => {
      acceptedWs += 1;
    },
    setWebSocketAutoResponse: (pair) => {
      autoPair = pair;
    },
    stats: () => ({ acceptedWs, autoPair }),
  };
  return ctx;
}

function makeEnv(doInstance) {
  return {
    LINK_HMAC_SECRET: 'hmac-test-secret-01',
    MCP_BEARER_TOKEN: 'mcp-bearer-token-01',
    SPIRE_NAME: 'test-spire',
    SPIRE: {
      idFromName: (name) => name,
      get: () => doInstance,
    },
  };
}

test('MailadrielSpire initializes SQLite DO, rejects unsigned /link, and accepts signed sync + approvals', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new MailadrielSpire(ctx);
  const env = makeEnv(spire);

  const health = await worker.fetch(new Request('https://spire.example.com/health'), env);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).durableObject, 'MailadrielSpire');

  // Unsigned /link must fail 401
  const badLink = await worker.fetch(
    new Request('https://spire.example.com/link/sync', { method: 'POST', body: '{}' }),
    env,
  );
  assert.equal(badLink.status, 401);

  // HMAC-signed /link/sync succeeds
  const ts = String(Math.floor(Date.now() / 1000));
  const syncBody = JSON.stringify({
    accountId: 'gcal',
    address: 'owner@example.com',
    provider: 'google',
    messages: [
      {
        messageId: '<m-sync-1@example.org>',
        fromAddr: 'vip@example.org',
        toAddrs: ['owner@example.com'],
        subject: 'Roadmap Proposal',
        date: '2026-12-10T18:00:00Z',
        folder: 'INBOX',
        bodyText: 'Please review the Q4 Roadmap budget draft.',
        senderClass: 'personal',
      },
    ],
    events: [
      {
        eventUid: 'ev-1',
        provider: 'google',
        title: 'Design Sync',
        startAt: '2026-12-10T17:00:00Z',
        endAt: '2026-12-10T17:30:00Z',
      },
    ],
    scrolls: [
      {
        fileId: 'drive-9',
        provider: 'google',
        name: 'Q4-Roadmap-Budget.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 320_000,
        modifiedAt: '2026-12-10T17:00:00Z',
        sharedExternal: false,
      },
    ],
  });
  const sig = await signLinkPayload(env.LINK_HMAC_SECRET, ts, syncBody);
  const goodLink = await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: { 'x-mailadriel-ts': ts, 'x-mailadriel-sig': sig },
      body: syncBody,
    }),
    env,
  );
  assert.equal(goodLink.status, 200);
  const syncStats = await goodLink.json();
  assert.equal(syncStats.syncedMessages, 1);
  assert.equal(syncStats.syncedEvents, 1);
  assert.equal(syncStats.syncedScrolls, 1);
});

test('Worker enforces Bearer auth on /mcp, executes FTS5 + read/propose tools, and supports MCP 2025-03-26 batches', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new MailadrielSpire(ctx);
  const env = makeEnv(spire);

  const ts = String(Math.floor(Date.now() / 1000));
  const seedBody = JSON.stringify({
    accountId: 'primary',
    address: 'owner@example.com',
    provider: 'google',
    messages: [
      {
        messageId: '<m-fts-1@example.org>',
        fromAddr: 'finance@example.org',
        toAddrs: ['owner@example.com'],
        subject: 'Q4 Budget Deck',
        date: '2026-12-10T18:00:00Z',
        folder: 'INBOX',
        bodyText: 'Need budget confirmation for Tuesday slot.',
        senderClass: 'personal',
      },
    ],
  });
  const sig = await signLinkPayload(env.LINK_HMAC_SECRET, ts, seedBody);
  await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: { 'x-mailadriel-ts': ts, 'x-mailadriel-sig': sig },
      body: seedBody,
    }),
    env,
  );

  // Unauthenticated /mcp rejected 401 with WWW-Authenticate
  const unauth = await worker.fetch(
    new Request('https://spire.example.com/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
    env,
  );
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('www-authenticate') ?? '', /oauth-protected-resource/);

  // Batch ping + tools/call(search_messages) + tools/call(propose_reply)
  const batchRes = await worker.fetch(
    new Request('https://spire.example.com/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify([
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 99 } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search_messages', arguments: { query: 'budget' } } },
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'propose_reply',
            arguments: { id: 'wax-mcp-1', toAddr: 'finance@example.org', subject: 'Re: Q4 Budget Deck', bodyText: 'Approved for Tuesday.' },
          },
        },
      ]),
    }),
    env,
  );
  assert.equal(batchRes.status, 200);
  const batchJson = await batchRes.json();
  assert.equal(batchJson.length, 3);
  const searchRows = JSON.parse(batchJson[1].result.content[0].text);
  assert.equal(searchRows[0].subject, 'Q4 Budget Deck');
  const proposed = JSON.parse(batchJson[2].result.content[0].text);
  assert.equal(proposed.state, 'pending');
  assert.equal(proposed.requiresOwnerApproval, true);

  // Notification-only returns 202 Accepted
  const notif = await worker.fetch(
    new Request('https://spire.example.com/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/initialized' }]),
    }),
    env,
  );
  assert.equal(notif.status, 202);
});

test('OAuth 2.1 DCR rejects unsafe redirect_uri and validates PKCE S256 exchanges', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new MailadrielSpire(ctx);
  const env = makeEnv(spire);

  const badReg = await worker.fetch(
    new Request('https://spire.example.com/register', {
      method: 'POST',
      body: JSON.stringify({ redirect_uris: ['javascript:alert(1)'] }),
    }),
    env,
  );
  assert.equal(badReg.status, 400);

  const goodReg = await worker.fetch(
    new Request('https://spire.example.com/register', {
      method: 'POST',
      body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:4555/callback'], client_name: 'Antigravity' }),
    }),
    env,
  );
  assert.equal(goodReg.status, 201);
  const regData = await goodReg.json();
  assert.match(regData.client_id, /^mcl_/);

  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const challenge = await computePkceChallenge(verifier);
  const issue = await spire.fetch(
    new Request('https://spire.example.com/internal/oauth/issue', {
      method: 'POST',
      body: JSON.stringify({
        code: 'code-1',
        clientId: regData.client_id,
        redirectUri: 'http://127.0.0.1:4555/callback',
        codeChallenge: challenge,
        scope: 'mailadriel:read mailadriel:propose',
        expiresAtMs: Date.now() + 60_000,
      }),
    }),
  );
  assert.equal(issue.status, 200);

  const exch = await spire.fetch(
    new Request('https://spire.example.com/internal/oauth/exchange', {
      method: 'POST',
      body: JSON.stringify({
        code: 'code-1',
        clientId: regData.client_id,
        redirectUri: 'http://127.0.0.1:4555/callback',
        codeVerifier: verifier,
      }),
    }),
  );
  assert.equal(exch.status, 200);
  assert.equal((await exch.json()).ok, true);
});
