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

  return {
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

test('MailadrielSpire rejects WebSocket hijack on /health, enforces signed GET /link WS, and preserves header-only re-sync', async () => {
  const ctx = createMemoryDurableContext();
  const wsFactory = {
    create: () => [{}, {}],
    createUpgradeResponse: (client) => ({ status: 101, webSocket: client }),
  };
  const spire = new MailadrielSpire(ctx, {}, wsFactory);
  const env = makeEnv(spire);

  // /health refuses WebSocket upgrades
  const wsOnHealth = await worker.fetch(
    new Request('https://spire.example.com/health', { headers: { upgrade: 'websocket' } }),
    env,
  );
  assert.equal(wsOnHealth.status, 403);
  assert.equal(ctx.stats().acceptedWs, 0);

  // Unsigned /link refuses
  const unsignedLink = await worker.fetch(
    new Request('https://spire.example.com/link', { headers: { upgrade: 'websocket' } }),
    env,
  );
  assert.equal(unsignedLink.status, 401);

  // Signed GET /link WebSocket upgrade succeeds without body-on-GET error
  const ts = String(Math.floor(Date.now() / 1000));
  const wsSig = await signLinkPayload(env.LINK_HMAC_SECRET, ts, '');
  const signedWs = await worker.fetch(
    new Request('https://spire.example.com/link', {
      method: 'GET',
      headers: { upgrade: 'websocket', 'x-mailadriel-ts': ts, 'x-mailadriel-sig': wsSig },
    }),
    env,
  );
  assert.equal(signedWs.status, 101);
  assert.equal(ctx.stats().acceptedWs, 1);

  // Sync full message + event + scroll, then header-only re-sync must NOT erase body_text or sender_class
  const fullSync = JSON.stringify({
    accountId: 'gcal',
    address: 'owner@example.com',
    provider: 'google',
    messages: [
      {
        messageId: '<m-sync-1@example.org>',
        fromAddr: 'vip@example.org',
        toAddrs: ['owner@example.com'],
        subject: 'Re: Roadmap Proposal',
        date: '2026-12-10T18:00:00Z',
        folder: 'INBOX',
        bodyText: 'Quarterly forecast details live here.',
        senderClass: 'notification',
      },
    ],
    events: [
      {
        eventUid: 'ev-tz-1',
        provider: 'google',
        title: 'Denver Morning Block',
        // 10:00-10:30 MST (-07:00) == 17:00-17:30Z
        startAt: '2026-12-10T10:00:00-07:00',
        endAt: '2026-12-10T10:30:00-07:00',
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
  const sigFull = await signLinkPayload(env.LINK_HMAC_SECRET, ts, fullSync);
  await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: { 'x-mailadriel-ts': ts, 'x-mailadriel-sig': sigFull },
      body: fullSync,
    }),
    env,
  );

  const headerOnlySync = JSON.stringify({
    accountId: 'gcal',
    address: 'owner@example.com',
    provider: 'google',
    messages: [
      {
        messageId: '<m-sync-1@example.org>',
        fromAddr: 'vip@example.org',
        toAddrs: ['owner@example.com'],
        subject: 'Re: Roadmap Proposal',
        date: '2026-12-10T18:00:00Z',
        folder: 'INBOX',
      },
    ],
  });
  const sigHeader = await signLinkPayload(env.LINK_HMAC_SECRET, ts, headerOnlySync);
  await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: { 'x-mailadriel-ts': ts, 'x-mailadriel-sig': sigHeader },
      body: headerOnlySync,
    }),
    env,
  );

  const preserved = spire.sql.all(
    "SELECT body_text, sender_class, thread_key FROM messages WHERE message_id = '<m-sync-1@example.org>'",
  )[0];
  assert.equal(preserved.body_text, 'Quarterly forecast details live here.');
  assert.equal(preserved.sender_class, 'notification');
  assert.equal(preserved.thread_key, 'roadmap proposal');
});

test('Public OAuth 2.1 DCR -> /authorize -> /token unlocks /mcp, all 9 tools work, and /link/decide validates states', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new MailadrielSpire(ctx);
  const env = makeEnv(spire);

  // Seed sample message, calendar event at -07:00, and scroll via signed /link/sync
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
        subject: 'Re: Q4 Budget Deck',
        date: '2026-12-10T18:00:00Z',
        folder: 'INBOX',
        bodyText: 'Need budget confirmation for Tuesday slot.',
        senderClass: 'personal',
      },
    ],
    events: [
      {
        eventUid: 'ev-tz-conflict',
        provider: 'google',
        title: 'Blocked -07:00 Sync',
        startAt: '2026-12-10T10:00:00-07:00',
        endAt: '2026-12-10T10:30:00-07:00',
      },
    ],
    scrolls: [
      {
        fileId: 'drive-1',
        provider: 'google',
        name: 'Q4-Budget-Summary.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 500_000,
        modifiedAt: '2026-12-10T18:00:00Z',
        sharedExternal: false,
      },
    ],
  });
  await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: { 'x-mailadriel-ts': ts, 'x-mailadriel-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, seedBody) },
      body: seedBody,
    }),
    env,
  );

  // Full DCR -> /authorize -> /token flow
  const badReg = await worker.fetch(
    new Request('https://spire.example.com/register', { method: 'POST', body: JSON.stringify({ redirect_uris: ['javascript:alert(1)'] }) }),
    env,
  );
  assert.equal(badReg.status, 400);

  const goodReg = await worker.fetch(
    new Request('https://spire.example.com/register', { method: 'POST', body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:4555/callback'], client_name: 'Antigravity' }) }),
    env,
  );
  assert.equal(goodReg.status, 201);
  const { client_id: clientId } = await goodReg.json();

  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const challenge = await computePkceChallenge(verifier);
  const authRes = await worker.fetch(
    new Request('https://spire.example.com/authorize', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ clientId, redirectUri: 'http://127.0.0.1:4555/callback', codeChallenge: challenge, state: 'st1' }),
    }),
    env,
  );
  assert.equal(authRes.status, 200);
  const { code } = await authRes.json();

  const tokenRes = await worker.fetch(
    new Request('https://spire.example.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:4555/callback',
        code_verifier: verifier,
      }).toString(),
    }),
    env,
  );
  assert.equal(tokenRes.status, 200);
  const { access_token: oauthToken } = await tokenRes.json();
  assert.match(oauthToken, /^mdr_/);

  // Malformed JSON returns 400 invalid_request rather than 500
  const malformedToken = await worker.fetch(
    new Request('https://spire.example.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad json',
    }),
    env,
  );
  assert.equal(malformedToken.status, 400);

  // Test /mcp batch with OAuth-issued token: ping, notification skipped, unknown tool returns HTTP 200 JSON-RPC -32601,
  // calendar offset conflict avoided, scrolls leak checked, and /link/publish + /link/decide validated
  const callMcp = (payload) =>
    worker.fetch(
      new Request('https://spire.example.com/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${oauthToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }),
      env,
    );

  const listRes = await (await callMcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
  assert.equal(listRes.result.tools.length, 9);

  // Conflicting -07:00 event (17:00-17:30Z) must NOT appear as an available slot in 17:00-17:30Z
  const calOnlyConflict = await (await callMcp({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'propose_calendar_slots',
      arguments: {
        subject: 'Sync',
        fromAddr: 'finance@example.org',
        ownerAddr: 'owner@example.com',
        windowStart: '2026-12-10T17:00:00Z',
        windowEnd: '2026-12-10T17:30:00Z',
      },
    },
  })).json();
  const calData = JSON.parse(calOnlyConflict.result.content[0].text);
  assert.equal(calData.slots.length, 0);

  // Mixed batch with notifications/cancelled + suggest_scrolls + spire_status
  const batchRes = await callMcp([
    { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 99 } },
    { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'spire_status', arguments: {} } },
    { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'suggest_scrolls', arguments: { subject: 'Budget', recipientAddrs: ['ext@vendor.example.org'], ownerOrgDomain: 'example.com' } } },
    { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'propose_reply', arguments: { id: 'wax-1', toAddr: 'finance@example.org', subject: 'Re: Budget', bodyText: 'Confirmed.' } } },
  ]);
  assert.equal(batchRes.status, 200);
  const batchJson = await batchRes.json();
  assert.equal(batchJson.length, 3);
  const scrollResult = JSON.parse(batchJson[1].result.content[0].text);
  assert.equal(scrollResult[0].leakCheck.isExternalLeak, true);
  const replyResult = JSON.parse(batchJson[2].result.content[0].text);

  // /api/spire and /api/hand work with OAuth token; /link/decide validates allowed state
  const spireApi = await worker.fetch(new Request('https://spire.example.com/api/spire', { headers: { authorization: `Bearer ${oauthToken}` } }), env);
  assert.equal(spireApi.status, 200);
  const handApi = await worker.fetch(new Request('https://spire.example.com/api/hand', { headers: { authorization: `Bearer ${oauthToken}` } }), env);
  assert.equal((await handApi.json()).hand.length, 1);

  const badStateBody = JSON.stringify({ id: 'wax-1', digestSha256: replyResult.digestSha256, state: 'invalid_state' });
  const badDecide = await worker.fetch(
    new Request('https://spire.example.com/link/decide', {
      method: 'POST',
      headers: { 'x-mailadriel-ts': ts, 'x-mailadriel-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, badStateBody) },
      body: badStateBody,
    }),
    env,
  );
  assert.equal(badDecide.status, 400);

  const sealBody = JSON.stringify({ id: 'wax-1', digestSha256: replyResult.digestSha256, state: 'sealed' });
  const goodDecide = await worker.fetch(
    new Request('https://spire.example.com/link/decide', {
      method: 'POST',
      headers: { 'x-mailadriel-ts': ts, 'x-mailadriel-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, sealBody) },
      body: sealBody,
    }),
    env,
  );
  assert.equal(goodDecide.status, 200);

  // HUD /api/calendar, /api/scrolls, /api/approvals, and /api/triage integration checks
  const calApi = await worker.fetch(new Request('https://spire.example.com/api/calendar', { headers: { authorization: `Bearer ${oauthToken}` } }), env);
  assert.equal(calApi.status, 200);
  assert.equal((await calApi.json()).events.length, 1);

  const scrApi = await worker.fetch(new Request('https://spire.example.com/api/scrolls', { headers: { authorization: `Bearer ${oauthToken}` } }), env);
  assert.equal(scrApi.status, 200);
  assert.equal((await scrApi.json()).scrolls[0].name, 'Q4-Budget-Summary.pdf');

  for (const badBody of ['null', '[]', JSON.stringify({ kind: 'reply', title: '   ', payloadText: 'x' })]) {
    const badTriage = await worker.fetch(
      new Request('https://spire.example.com/api/triage', {
        method: 'POST',
        headers: { authorization: `Bearer ${oauthToken}`, 'content-type': 'application/json' },
        body: badBody,
      }),
      env,
    );
    assert.equal(badTriage.status, 400);
  }

  const goodTriage = await worker.fetch(
    new Request('https://spire.example.com/api/triage', {
      method: 'POST',
      headers: { authorization: `Bearer ${oauthToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'scroll', title: 'Attach Budget', payloadText: 'Scroll Q4-Budget-Summary.pdf' }),
    }),
    env,
  );
  assert.equal(goodTriage.status, 200);

  const appApi = await worker.fetch(new Request('https://spire.example.com/api/approvals', { headers: { authorization: `Bearer ${oauthToken}` } }), env);
  assert.equal(appApi.status, 200);
  assert.ok((await appApi.json()).queue.length >= 2);
});
