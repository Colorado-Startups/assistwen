import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  DEFAULT_PROTOCOL_VERSION,
  LEGACY_PROTOCOL_VERSION,
} from '@colorado-startups/character-kit/worker';
import worker, { AssistwenSpire } from '../src/index.ts';
import { signLinkPayload } from '../src/auth.ts';
import { clampFiniteInt, handleMcpRequest } from '../src/mcp.ts';
import type { DurableContextLike, WebSocketPairFactory } from '../src/do.ts';
import type { DurableStorage } from '../../src/store/sql.ts';
import { computePkceChallenge } from '../../src/providers/pkce.ts';

function createMemoryDurableContext(): DurableContextLike & {
  readonly storage: DurableStorage;
  readonly stats: () => { readonly acceptedWs: number; readonly autoPair: unknown };
} {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  let autoPair: unknown = null;
  let acceptedWs = 0;

  return {
    storage: {
      sql: {
        exec: <T = Record<string, unknown>>(query: string, ...bindings: unknown[]) => ({
          toArray: () => raw.prepare(query).all(...(bindings as SQLInputValue[])) as T[],
        }),
      },
      transactionSync: <T>(fn: () => T): T => {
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
    blockConcurrencyWhile: <T>(fn: () => Promise<T>) => fn(),
    acceptWebSocket: () => {
      acceptedWs += 1;
    },
    setWebSocketAutoResponse: (pair: unknown) => {
      autoPair = pair;
    },
    stats: () => ({ acceptedWs, autoPair }),
  };
}

function makeEnv(doInstance: AssistwenSpire) {
  return {
    LINK_HMAC_SECRET: 'hmac-test-secret-01',
    MCP_BEARER_TOKEN: 'mcp-bearer-token-01',
    SPIRE_NAME: 'test-spire',
    SPIRE: {
      idFromName: (name: string) => name,
      get: () => doInstance,
    },
  };
}

test('AssistwenSpire rejects WebSocket hijack on /health, enforces signed GET /link WS, and preserves header-only re-sync', async () => {
  const ctx = createMemoryDurableContext();
  const wsFactory: WebSocketPairFactory = {
    create: () => [{}, {}],
    createUpgradeResponse: (client: unknown) => ({ status: 101, webSocket: client }) as unknown as Response,
  };
  const spire = new AssistwenSpire(ctx, {}, wsFactory);
  const env = makeEnv(spire);

  const wsOnHealth = await worker.fetch(
    new Request('https://spire.example.com/health', { headers: { upgrade: 'websocket' } }),
    env,
  );
  assert.equal(wsOnHealth.status, 403);
  assert.equal(ctx.stats().acceptedWs, 0);

  const unsignedLink = await worker.fetch(
    new Request('https://spire.example.com/link', { headers: { upgrade: 'websocket' } }),
    env,
  );
  assert.equal(unsignedLink.status, 401);

  const ts = String(Math.floor(Date.now() / 1000));
  const wsSig = await signLinkPayload(env.LINK_HMAC_SECRET, ts, '');
  const signedWs = await worker.fetch(
    new Request('https://spire.example.com/link', {
      method: 'GET',
      headers: { upgrade: 'websocket', 'x-assistwen-ts': ts, 'x-assistwen-sig': wsSig },
    }),
    env,
  );
  assert.equal(signedWs.status, 101);
  assert.equal(ctx.stats().acceptedWs, 1);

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
      headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': sigFull },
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
      headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': sigHeader },
      body: headerOnlySync,
    }),
    env,
  );

  const preserved = spire.sql.all<{ body_text: string; sender_class: string; thread_key: string }>(
    "SELECT body_text, sender_class, thread_key FROM messages WHERE message_id = '<m-sync-1@example.org>'",
  )[0]!;
  assert.equal(preserved.body_text, 'Quarterly forecast details live here.');
  assert.equal(preserved.sender_class, 'notification');
  assert.equal(preserved.thread_key, 'roadmap proposal');
});

test('Public OAuth 2.1 DCR -> GET/POST /authorize (HTML/302/JSON) -> /token unlocks /mcp, all 12 tools + annotations work, and /link/decide validates states', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx);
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
      headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, seedBody) },
      body: seedBody,
    }),
    env,
  );

  const badReg = await worker.fetch(
    new Request('https://spire.example.com/register', { method: 'POST', body: JSON.stringify({ redirect_uris: ['javascript:alert(1)'] }) }),
    env,
  );
  assert.equal(badReg.status, 400);

  const goodReg = await worker.fetch(
    new Request('https://spire.example.com/register', { method: 'POST', body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:4555/callback'], client_name: 'Antigravity <Test>' }) }),
    env,
  );
  assert.equal(goodReg.status, 201);
  const { client_id: clientId } = (await goodReg.json()) as { client_id: string };
  assert.match(clientId, /^astc_/);

  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const challenge = await computePkceChallenge(verifier);

  // GET /authorize rejects unregistered client, wrong redirect_uri, or non-S256 PKCE
  const badGetAuth = await worker.fetch(
    new Request(`https://spire.example.com/authorize?client_id=astc_missing&redirect_uri=${encodeURIComponent('http://127.0.0.1:4555/callback')}&code_challenge=${challenge}&code_challenge_method=S256`),
    env,
  );
  assert.equal(badGetAuth.status, 400);
  const badRedirectAuth = await worker.fetch(
    new Request(`https://spire.example.com/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent('https://evil.example.org/cb')}&code_challenge=${challenge}&code_challenge_method=S256`),
    env,
  );
  assert.equal(badRedirectAuth.status, 400);

  const badScopeGetAuth = await worker.fetch(
    new Request(`https://spire.example.com/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent('http://127.0.0.1:4555/callback')}&code_challenge=${challenge}&code_challenge_method=S256&scope=${encodeURIComponent('assistwen:admin')}`),
    env,
  );
  assert.equal(badScopeGetAuth.status, 400);
  assert.equal(((await badScopeGetAuth.json()) as { error: string }).error, 'invalid_scope');

  // GET /authorize renders strict-CSP HTML consent form with form-action 'self' <redirectOrigin>, escaped client name, and zero inline script
  const getAuth = await worker.fetch(
    new Request(`https://spire.example.com/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent('http://127.0.0.1:4555/callback')}&code_challenge=${challenge}&code_challenge_method=S256&state=st_browser&scope=${encodeURIComponent('assistwen:read')}`),
    env,
  );
  assert.equal(getAuth.status, 200);
  assert.match(getAuth.headers.get('content-type') ?? '', /^text\/html/);
  const csp = getAuth.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /form-action 'self' http:\/\/127\.0\.0\.1:4555(?:;|$)/);
  const html = await getAuth.text();
  assert.match(html, /<form method="POST" action="\/authorize">/);
  assert.match(html, /name="owner_token"/);
  assert.match(html, /Antigravity &lt;Test&gt;/);
  assert.doesNotMatch(html, /<script|\u2014| \u2013 /i);

  const badScopePostAuth = await worker.fetch(
    new Request('https://spire.example.com/authorize', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ clientId, redirectUri: 'http://127.0.0.1:4555/callback', codeChallenge: challenge, scope: 'assistwen:read unknown:write' }),
    }),
    env,
  );
  assert.equal(badScopePostAuth.status, 400);
  assert.equal(((await badScopePostAuth.json()) as { error: string }).error, 'invalid_scope');

  // POST /authorize form submit rejects bad owner_token and 302-redirects with code+state on match
  const badFormAuth = await worker.fetch(
    new Request('https://spire.example.com/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:4555/callback',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'st_browser',
        owner_token: 'wrong-token',
      }).toString(),
    }),
    env,
  );
  assert.equal(badFormAuth.status, 401);

  const formAuth = await worker.fetch(
    new Request('https://spire.example.com/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:4555/callback',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'st_browser',
        scope: 'assistwen:read',
        owner_token: env.MCP_BEARER_TOKEN,
      }).toString(),
    }),
    env,
  );
  assert.equal(formAuth.status, 302);
  const formLoc = new URL(formAuth.headers.get('location') ?? '');
  assert.equal(formLoc.origin + formLoc.pathname, 'http://127.0.0.1:4555/callback');
  assert.equal(formLoc.searchParams.get('state'), 'st_browser');
  const formCode = formLoc.searchParams.get('code') ?? '';
  assert.match(formCode, /^asto_/);

  // POST /authorize JSON without Accept: application/json returns 302; with Accept: application/json returns JSON
  const json302Auth = await worker.fetch(
    new Request('https://spire.example.com/authorize', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ clientId, redirectUri: 'http://127.0.0.1:4555/callback', codeChallenge: challenge, state: 'st302' }),
    }),
    env,
  );
  assert.equal(json302Auth.status, 302);
  assert.match(json302Auth.headers.get('location') ?? '', /code=asto_.*&state=st302/);

  const authRes = await worker.fetch(
    new Request('https://spire.example.com/authorize', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ clientId, redirectUri: 'http://127.0.0.1:4555/callback', codeChallenge: challenge, state: 'st1' }),
    }),
    env,
  );
  assert.equal(authRes.status, 200);
  const { code } = (await authRes.json()) as { code: string };
  assert.match(code, /^asto_/);

  // Verify duplicate form params preserve URLSearchParams.get() first-value semantics without prototype pollution
  const dupAuth = await worker.fetch(
    new Request('https://spire.example.com/authorize', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ clientId, redirectUri: 'http://127.0.0.1:4555/callback', codeChallenge: challenge, state: 'st_dup' }),
    }),
    env,
  );
  const { code: dupCode } = (await dupAuth.json()) as { code: string };
  const dupFirstBad = await worker.fetch(
    new Request('https://spire.example.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `grant_type=authorization_code&code=${encodeURIComponent(dupCode)}&client_id=${encodeURIComponent(clientId)}&client_id=evil&redirect_uri=${encodeURIComponent('http://127.0.0.1:4555/callback')}&code_verifier=wrong&code_verifier=${encodeURIComponent(verifier)}&__proto__=polluted`,
    }),
    env,
  );
  assert.equal(dupFirstBad.status, 400);
  assert.equal(((await dupFirstBad.json()) as { error: string }).error, 'invalid_grant');

  // Verify browser form code exchanges cleanly at /token (preserving first-value duplicate params) with read-only scope and enforces OAuth scopes
  const formTokenRes = await worker.fetch(
    new Request('https://spire.example.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `${new URLSearchParams({
        grant_type: 'authorization_code',
        code: formCode,
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:4555/callback',
        code_verifier: verifier,
      }).toString()}&client_id=evil_second&code_verifier=wrong_second&__proto__=polluted`,
    }),
    env,
  );
  assert.equal(formTokenRes.status, 200);
  const formTokenPayload = (await formTokenRes.json()) as { access_token: string; scope: string };
  assert.match(formTokenPayload.access_token, /^ast_/);
  assert.equal(formTokenPayload.scope, 'assistwen:read');

  const readOnlySearch = (await (await worker.fetch(
    new Request('https://spire.example.com/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${formTokenPayload.access_token}`,
        'content-type': 'application/json',
        'x-assistwen-scope': 'assistwen:propose',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 201, method: 'tools/call', params: { name: 'search_messages', arguments: { query: 'budget' } } }),
    }),
    env,
  )).json()) as { result?: { content: Array<{ text: string }> }; error?: unknown };
  assert.equal(readOnlySearch.error, undefined);
  assert.equal((JSON.parse(readOnlySearch.result!.content[0]!.text) as unknown[]).length, 1);

  const readOnlyAliasSearch = (await (await worker.fetch(
    new Request('https://spire.example.com/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${formTokenPayload.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 202, method: 'tools/call', params: { name: 'search', arguments: { query: 'budget' } } }),
    }),
    env,
  )).json()) as { result?: { content: Array<{ text: string }> }; error?: unknown };
  assert.equal(readOnlyAliasSearch.error, undefined);
  assert.equal((JSON.parse(readOnlyAliasSearch.result!.content[0]!.text) as { results: unknown[] }).results.length, 1);

  const readOnlyPropose = (await (await worker.fetch(
    new Request('https://spire.example.com/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${formTokenPayload.access_token}`,
        'content-type': 'application/json',
        'x-assistwen-scope': 'assistwen:propose',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 203,
        method: 'tools/call',
        params: { name: 'propose_reply', arguments: { toAddr: 'finance@example.org', subject: 'Re: Budget', bodyText: 'Blocked.' } },
      }),
    }),
    env,
  )).json()) as { error?: { code: number; message: string } };
  assert.equal(readOnlyPropose.error?.code, -32003);
  assert.match(readOnlyPropose.error?.message ?? '', /assistwen:propose/);

  const readOnlyTriage = await worker.fetch(
    new Request('https://spire.example.com/api/triage', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${formTokenPayload.access_token}`,
        'content-type': 'application/json',
        'x-assistwen-scope': 'assistwen:propose',
      },
      body: JSON.stringify({ kind: 'reply', title: 'Should Fail', payloadText: 'Blocked.' }),
    }),
    env,
  );
  assert.equal(readOnlyTriage.status, 403);
  assert.equal(((await readOnlyTriage.json()) as { error: string }).error, 'insufficient_scope');

  // Verify assistwen:propose-only token is rejected on read-only MCP tools and GET /api/spire
  const proposeAuth = await worker.fetch(
    new Request('https://spire.example.com/authorize', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        clientId,
        redirectUri: 'http://127.0.0.1:4555/callback',
        codeChallenge: challenge,
        state: 'st_propose_only',
        scope: 'assistwen:propose',
      }),
    }),
    env,
  );
  assert.equal(proposeAuth.status, 200);
  const { code: proposeCode } = (await proposeAuth.json()) as { code: string };
  const proposeTokenRes = await worker.fetch(
    new Request('https://spire.example.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: proposeCode,
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:4555/callback',
        code_verifier: verifier,
      }).toString(),
    }),
    env,
  );
  assert.equal(proposeTokenRes.status, 200);
  const proposeTokenPayload = (await proposeTokenRes.json()) as { access_token: string; scope: string };
  assert.equal(proposeTokenPayload.scope, 'assistwen:propose');

  for (const readTool of ['search_messages', 'search']) {
    const blockedRead = (await (await worker.fetch(
      new Request('https://spire.example.com/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${proposeTokenPayload.access_token}`,
          'content-type': 'application/json',
          'x-assistwen-scope': 'assistwen:read',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 204, method: 'tools/call', params: { name: readTool, arguments: { query: 'budget' } } }),
      }),
      env,
    )).json()) as { error?: { code: number; message: string } };
    assert.equal(blockedRead.error?.code, -32003);
    assert.match(blockedRead.error?.message ?? '', /assistwen:read/);
  }

  const blockedSpireApi = await worker.fetch(
    new Request('https://spire.example.com/api/spire', {
      headers: {
        authorization: `Bearer ${proposeTokenPayload.access_token}`,
        'x-assistwen-scope': 'assistwen:read',
      },
    }),
    env,
  );
  assert.equal(blockedSpireApi.status, 403);
  assert.equal(((await blockedSpireApi.json()) as { error: string }).error, 'insufficient_scope');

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
  const { access_token: oauthToken } = (await tokenRes.json()) as { access_token: string };
  assert.match(oauthToken, /^ast_/);

  const malformedToken = await worker.fetch(
    new Request('https://spire.example.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad json',
    }),
    env,
  );
  assert.equal(malformedToken.status, 400);

  const callMcp = (payload: unknown) =>
    worker.fetch(
      new Request('https://spire.example.com/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${oauthToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }),
      env,
    );

  const initDefault = (await (
    await callMcp({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '1999-01-01' } })
  ).json()) as { result: { protocolVersion: string } };
  assert.equal(initDefault.result.protocolVersion, DEFAULT_PROTOCOL_VERSION);

  const initNegotiated = (await (
    await callMcp({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: LEGACY_PROTOCOL_VERSION } })
  ).json()) as { result: { protocolVersion: string } };
  assert.equal(initNegotiated.result.protocolVersion, LEGACY_PROTOCOL_VERSION);

  const listRes = (await (await callMcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()) as {
    result: {
      tools: Array<{
        name: string;
        annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
      }>;
    };
  };
  assert.equal(listRes.result.tools.length, 12);
  for (const tool of listRes.result.tools) {
    assert.ok(tool.annotations, `${tool.name} should include MCP annotations`);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.openWorldHint, false);
    if (tool.name.startsWith('propose_')) {
      assert.equal(tool.annotations.readOnlyHint, false);
    } else {
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.equal(tool.annotations.idempotentHint, true);
    }
  }

  // OpenAI-compatible search + fetch aliases work over read-only FTS5
  const searchRes = (await (await callMcp({
    jsonrpc: '2.0',
    id: 101,
    method: 'tools/call',
    params: { name: 'search', arguments: { query: 'budget' } },
  })).json()) as { result: { content: Array<{ text: string }> } };
  const searchData = JSON.parse(searchRes.result.content[0]!.text) as {
    results: Array<{ id: string; messageId: string; title: string; url: string }>;
  };
  assert.equal(searchData.results.length, 1);
  assert.equal(searchData.results[0]!.id, searchData.results[0]!.url);
  assert.ok(searchData.results[0]!.id.startsWith('assistwen://message/%3Cm-fts-1%40example.org%3E?row='));
  assert.equal(searchData.results[0]!.messageId, '<m-fts-1@example.org>');
  assert.equal(searchData.results[0]!.title, 'Re: Q4 Budget Deck');

  const fetchRes = (await (await callMcp({
    jsonrpc: '2.0',
    id: 102,
    method: 'tools/call',
    params: { name: 'fetch', arguments: { id: searchData.results[0]!.id } },
  })).json()) as { result: { content: Array<{ text: string }> } };
  const fetchData = JSON.parse(fetchRes.result.content[0]!.text) as {
    id: string;
    text: string;
    metadata: { messageId: string };
  };
  assert.equal(fetchData.id, searchData.results[0]!.id);
  assert.equal(fetchData.metadata.messageId, '<m-fts-1@example.org>');
  assert.match(fetchData.text, /Need budget confirmation/);

  const calOnlyConflict = (await (
    await callMcp({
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
    })
  ).json()) as { result: { content: Array<{ text: string }> } };
  const calData = JSON.parse(calOnlyConflict.result.content[0]!.text) as { slots: unknown[]; staged?: boolean };
  assert.equal(calData.slots.length, 0);
  assert.equal(calData.staged, false);

  const batchRes = await callMcp([
    { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 99 } },
    { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'spire_status', arguments: {} } },
    { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'suggest_scrolls', arguments: { subject: 'Budget', recipientAddrs: ['ext@vendor.example.org'], ownerOrgDomain: 'example.com' } } },
    { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'propose_reply', arguments: { id: 'wax-1', toAddr: 'finance@example.org', subject: 'Re: Budget', bodyText: 'Confirmed.' } } },
  ]);
  assert.equal(batchRes.status, 200);
  const batchJson = (await batchRes.json()) as Array<{ result: { content: Array<{ text: string }> } }>;
  assert.equal(batchJson.length, 3);
  const scrollResult = JSON.parse(batchJson[1]!.result.content[0]!.text) as Array<{ leakCheck: { isExternalLeak: boolean } }>;
  assert.equal(scrollResult[0]!.leakCheck.isExternalLeak, true);
  const replyResult = JSON.parse(batchJson[2]!.result.content[0]!.text) as { digestSha256: string };

  const spireApi = await worker.fetch(new Request('https://spire.example.com/api/spire', { headers: { authorization: `Bearer ${oauthToken}` } }), env);
  assert.equal(spireApi.status, 200);
  const handApi = await worker.fetch(new Request('https://spire.example.com/api/hand', { headers: { authorization: `Bearer ${oauthToken}` } }), env);
  assert.equal(((await handApi.json()) as { hand: unknown[] }).hand.length, 1);

  const badStateBody = JSON.stringify({ id: 'wax-1', digestSha256: replyResult.digestSha256, state: 'invalid_state' });
  const badDecide = await worker.fetch(
    new Request('https://spire.example.com/link/decide', {
      method: 'POST',
      headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, badStateBody) },
      body: badStateBody,
    }),
    env,
  );
  assert.equal(badDecide.status, 400);

  const sealBody = JSON.stringify({ id: 'wax-1', digestSha256: replyResult.digestSha256, state: 'sealed' });
  const goodDecide = await worker.fetch(
    new Request('https://spire.example.com/link/decide', {
      method: 'POST',
      headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, sealBody) },
      body: sealBody,
    }),
    env,
  );
  assert.equal(goodDecide.status, 200);

  const calApi = await worker.fetch(new Request('https://spire.example.com/api/calendar', { headers: { authorization: `Bearer ${oauthToken}` } }), env);
  assert.equal(calApi.status, 200);
  const calJson = (await calApi.json()) as { events: unknown[]; slots: unknown[] };
  assert.equal(calJson.events.length, 1);
  assert.equal(calJson.slots.length, 3);

  const scrApi = await worker.fetch(new Request('https://spire.example.com/api/scrolls', { headers: { authorization: `Bearer ${oauthToken}` } }), env);
  assert.equal(scrApi.status, 200);
  assert.equal(((await scrApi.json()) as { scrolls: Array<{ name: string }> }).scrolls[0]!.name, 'Q4-Budget-Summary.pdf');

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
  assert.ok(((await appApi.json()) as { queue: unknown[] }).queue.length >= 2);
});

async function issueScopedToken(
  env: ReturnType<typeof makeEnv>,
  scope: string,
): Promise<string> {
  const reg = await worker.fetch(
    new Request('https://spire.example.com/register', {
      method: 'POST',
      body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:4556/cb'], client_name: 'S7 Scope Client' }),
    }),
    env,
  );
  const { client_id: clientId } = (await reg.json()) as { client_id: string };
  const verifier = 's7_verifier_abcdefghijklmnopqrstuvwxyz_0123456789';
  const challenge = await computePkceChallenge(verifier);
  const authRes = await worker.fetch(
    new Request('https://spire.example.com/authorize', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        clientId,
        redirectUri: 'http://127.0.0.1:4556/cb',
        codeChallenge: challenge,
        scope,
      }),
    }),
    env,
  );
  const { code } = (await authRes.json()) as { code: string };
  const tokRes = await worker.fetch(
    new Request('https://spire.example.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:4556/cb',
        code_verifier: verifier,
      }).toString(),
    }),
    env,
  );
  const { access_token } = (await tokRes.json()) as { access_token: string };
  return access_token;
}

test('Edge DO enforces 16 KB truncation, 90-day body compaction, cron-sync, sync-now, contacts, persona, deck-purity, jokers, rest-day, and scopes', async () => {
  const ctx = createMemoryDurableContext();
  const calls: string[] = [];
  const b64u = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
  const mockFetch = (async (input: string | URL | Request) => {
    const u = String(input);
    calls.push(u);
    if (u === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'refreshed-g-tok', expires_in: 3600 }));
    }
    if (u.endsWith('/users/me/profile')) {
      return new Response(JSON.stringify({ emailAddress: 'owner@example.com', historyId: '5001' }));
    }
    if (u.includes('/users/me/messages?')) {
      return new Response(JSON.stringify({ messages: [{ id: 'edge-m1' }, { id: 'edge-m2' }] }));
    }
    if (u.endsWith('/users/me/messages/edge-m1?format=full')) {
      return new Response(
        JSON.stringify({
          id: 'edge-m1',
          threadId: 'th-edge-1',
          snippet: 'Personal note',
          payload: {
            headers: [
              { name: 'From', value: 'vip@partner.example.org' },
              { name: 'To', value: 'owner@example.com' },
              { name: 'Subject', value: 'Q1 Launch' },
              { name: 'Date', value: '2026-12-11T12:00:00Z' },
            ],
            body: { data: b64u('A'.repeat(20_000)) },
            mimeType: 'text/plain',
          },
        }),
      );
    }
    if (u.endsWith('/users/me/messages/edge-m2?format=full')) {
      return new Response(
        JSON.stringify({
          id: 'edge-m2',
          threadId: 'th-edge-2',
          snippet: 'Newsletter',
          payload: {
            headers: [
              { name: 'From', value: 'digest@news.example.org' },
              { name: 'To', value: 'owner@example.com' },
              { name: 'Subject', value: 'Weekly Roundup' },
              { name: 'Date', value: '2026-12-11T08:00:00Z' },
              { name: 'List-Unsubscribe', value: '<https://news.example.org/unsub>' },
            ],
          },
        }),
      );
    }
    if (u.includes('/calendar/v3/calendars/primary/events?')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'edge-ev-1',
              summary: 'Founder Sync',
              start: { dateTime: '2026-12-12T17:00:00Z', timeZone: 'UTC' },
              end: { dateTime: '2026-12-12T17:30:00Z', timeZone: 'UTC' },
            },
          ],
        }),
      );
    }
    const parsed = new URL(u);
    if (parsed.hostname === 'people.googleapis.com' && parsed.pathname === '/v1/people/me/connections') {
      return new Response(
        JSON.stringify({
          connections: [
            {
              names: [{ displayName: 'Partner Lead' }],
              emailAddresses: [{ value: 'vip@partner.example.org', metadata: { primary: true } }],
              organizations: [{ domain: 'partner.example.org' }],
              memberships: [{ contactGroupMembership: { contactGroupId: 'starred' } }],
            },
          ],
        }),
      );
    }
    if (u.endsWith('/STYLE.md')) {
      return new Response('Concise, warm, and direct.');
    }
    if (u.endsWith('/initiatives.md')) {
      return new Response('- Ship S7 edge sync');
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const envSecrets = {
    GOOGLE_CLIENT_SECRET: 'g-sec-binding-1',
    GOOGLE_REFRESH_TOKEN: 'g-ref-binding-1',
    GITHUB_VAULT_TOKEN: 'gh-vault-binding-1',
  };
  const spire = new AssistwenSpire(ctx, envSecrets, undefined, mockFetch);
  const env = makeEnv(spire);

  // 0. External /internal/* requests are blocked with HTTP 403
  const extCron = await worker.fetch(
    new Request('https://spire.example.com/internal/cron-sync', { method: 'POST' }),
    env,
  );
  assert.equal(extCron.status, 403);
  const extVerify = await worker.fetch(
    new Request('https://spire.example.com/internal/oauth/verify', { method: 'POST', body: '{}' }),
    env,
  );
  assert.equal(extVerify.status, 403);

  // 1. Scheduled cron-sync without provider token skips gracefully without failing
  await worker.scheduled({}, env);
  const skipRes = await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }));
  assert.equal(skipRes.status, 200);
  assert.deepEqual(await skipRes.json(), { ok: true, syncedMessages: 0, skipped: 'no-provider-token' });

  // 2. Seed an old (>90 days) message with 1200 chars and a recent >16 KB message via /link/sync
  const ts = String(Math.floor(Date.now() / 1000));
  const oldDate = new Date(Date.now() - 120 * 86_400_000).toISOString();
  const recentDate = new Date().toISOString();
  const compactBatch = JSON.stringify({
    accountId: 'primary',
    address: 'owner@example.com',
    provider: 'google',
    messages: [
      {
        messageId: '<old-msg@example.org>',
        fromAddr: 'vip@partner.example.org',
        toAddrs: ['owner@example.com'],
        subject: 'Old Thread',
        date: oldDate,
        folder: 'INBOX',
        bodyText: 'O'.repeat(1200),
        senderClass: 'personal',
      },
      {
        messageId: '<huge-recent@example.org>',
        fromAddr: 'vip@partner.example.org',
        toAddrs: ['owner@example.com'],
        subject: 'Huge Recent',
        date: recentDate,
        folder: 'INBOX',
        bodyText: 'R'.repeat(20_000),
        senderClass: 'personal',
      },
    ],
  });
  const syncRes = await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, compactBatch) },
      body: compactBatch,
    }),
    env,
  );
  assert.equal(syncRes.status, 200);

  const oldRow = spire.sql.all<{ len: number }>(
    "SELECT length(body_text) AS len FROM messages WHERE message_id = '<old-msg@example.org>'",
  )[0]!;
  assert.equal(oldRow.len, 500);
  const recentRow = spire.sql.all<{ len: number }>(
    "SELECT length(body_text) AS len FROM messages WHERE message_id = '<huge-recent@example.org>'",
  )[0]!;
  assert.equal(recentRow.len, 16_384);

  // 3. Configure non-secret provider + GitHub Vault config via HMAC-protected /link/configure
  const rejectedSecretCfg = JSON.stringify({ provider: 'google', clientId: 'g-client-1', refreshToken: 'leak' });
  const badSecretRes = await worker.fetch(
    new Request('https://spire.example.com/link/configure', {
      method: 'POST',
      headers: {
        'x-assistwen-ts': ts,
        'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, rejectedSecretCfg),
      },
      body: rejectedSecretCfg,
    }),
    env,
  );
  assert.equal(badSecretRes.status, 400);

  const badVaultCfg = JSON.stringify({ repo: '../etc/passwd', branch: 'main/../../x' });
  const badVaultRes = await worker.fetch(
    new Request('https://spire.example.com/link/configure', {
      method: 'POST',
      headers: {
        'x-assistwen-ts': ts,
        'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, badVaultCfg),
      },
      body: badVaultCfg,
    }),
    env,
  );
  assert.equal(badVaultRes.status, 400);

  const validCfgBody = JSON.stringify({
    provider: 'google',
    accountId: 'g-edge',
    address: 'owner@example.com',
    clientId: 'g-client-1',
    repo: 'owner-org/assistwen-vault',
    branch: 'main',
  });
  const cfgRes = await worker.fetch(
    new Request('https://spire.example.com/link/configure', {
      method: 'POST',
      headers: {
        'x-assistwen-ts': ts,
        'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, validCfgBody),
      },
      body: validCfgBody,
    }),
    env,
  );
  assert.equal(cfgRes.status, 200);
  assert.deepEqual(await cfgRes.json(), { ok: true, providerConfigured: true, vaultConfigured: true });

  const metaDump = JSON.stringify(spire.sql.all('SELECT key, value FROM meta'));
  assert.doesNotMatch(metaDump, /g-sec-binding-1|g-ref-binding-1|gh-vault-binding-1|refreshed-g-tok/);

  const readToken = await issueScopedToken(env, 'assistwen:read');
  const proposeToken = await issueScopedToken(env, 'assistwen:propose');
  const fullToken = await issueScopedToken(env, 'assistwen:read assistwen:propose');

  // Scope checks: read-only blocked from POST /api/*, propose-only blocked from GET /api/*
  assert.equal(
    (await worker.fetch(new Request('https://spire.example.com/api/sync-now', { method: 'POST', headers: { authorization: `Bearer ${readToken}` } }), env)).status,
    403,
  );
  assert.equal(
    (await worker.fetch(new Request('https://spire.example.com/api/contacts', { headers: { authorization: `Bearer ${proposeToken}` } }), env)).status,
    403,
  );
  assert.equal(
    (await worker.fetch(new Request('https://spire.example.com/api/persona', { headers: { authorization: `Bearer ${proposeToken}` } }), env)).status,
    403,
  );
  assert.equal(
    (await worker.fetch(new Request('https://spire.example.com/api/deck-purity', { headers: { authorization: `Bearer ${proposeToken}` } }), env)).status,
    403,
  );
  assert.equal(
    (await worker.fetch(new Request('https://spire.example.com/api/jokers', { method: 'POST', headers: { authorization: `Bearer ${readToken}` }, body: JSON.stringify({ jokers: ['dawn_shield'] }) }), env)).status,
    403,
  );

  // Owner-only guard: OAuth tokens (even with full read+propose scope and spoofed x-assistwen-owner header)
  // are rejected with 403 owner_token_required on all 5 owner-configuration/sync write routes, while POST /api/triage works.
  const ownerOnlyRoutes: Array<{ path: string; body: unknown }> = [
    { path: '/api/persona', body: { styleAttunementPct: 99 } },
    { path: '/api/contacts', body: { addr: 'vip@partner.example.org', vipTier: 3 } },
    { path: '/api/jokers', body: { jokers: ['dawn_shield'] } },
    { path: '/api/rest-day', body: { date: '2026-12-13' } },
    { path: '/api/sync-now', body: {} },
  ];
  for (const route of ownerOnlyRoutes) {
    const oauthRes = await worker.fetch(
      new Request(`https://spire.example.com${route.path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${fullToken}`,
          'content-type': 'application/json',
          'x-assistwen-owner': '1',
        },
        body: JSON.stringify(route.body),
      }),
      env,
    );
    assert.equal(oauthRes.status, 403, `Expected 403 for OAuth token on ${route.path}`);
    assert.deepEqual(await oauthRes.json(), { error: 'owner_token_required' });

    const directMissingHeader = await spire.fetch(
      new Request(`https://spire.example.com${route.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(route.body),
      }),
    );
    assert.equal(directMissingHeader.status, 403, `Expected 403 for direct DO call without owner header on ${route.path}`);
    assert.deepEqual(await directMissingHeader.json(), { error: 'owner_token_required' });

    const directZeroHeader = await spire.fetch(
      new Request(`https://spire.example.com${route.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-assistwen-owner': '0' },
        body: JSON.stringify(route.body),
      }),
    );
    assert.equal(directZeroHeader.status, 403, `Expected 403 for direct DO call with x-assistwen-owner: 0 on ${route.path}`);
    assert.deepEqual(await directZeroHeader.json(), { error: 'owner_token_required' });
  }

  const oauthTriage = await worker.fetch(
    new Request('https://spire.example.com/api/triage', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${fullToken}`,
        'content-type': 'application/json',
        'x-assistwen-owner': '1',
      },
      body: JSON.stringify({ kind: 'reply', title: 'Propose Reply', payloadText: 'Draft text for owner review.' }),
    }),
    env,
  );
  assert.equal(oauthTriage.status, 200);
  assert.equal(((await oauthTriage.json()) as { state: string }).state, 'pending');

  // Trigger owner-authenticated POST /api/sync-now
  const syncNowRes = await worker.fetch(
    new Request('https://spire.example.com/api/sync-now', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}` },
    }),
    env,
  );
  assert.equal(syncNowRes.status, 200);
  const syncNowJson = (await syncNowRes.json()) as {
    ok: boolean;
    syncedMessages: number;
    syncedEvents: number;
    syncedContacts: number;
    personaSynced: boolean;
  };
  assert.equal(syncNowJson.ok, true);
  assert.equal(syncNowJson.syncedMessages, 2);
  assert.equal(syncNowJson.syncedEvents, 1);
  assert.equal(syncNowJson.syncedContacts, 1);
  assert.equal(syncNowJson.personaSynced, true);
  assert.ok(calls.some((u) => u === 'https://oauth2.googleapis.com/token'));
  const postSyncMetaDump = JSON.stringify(spire.sql.all('SELECT key, value FROM meta'));
  assert.doesNotMatch(postSyncMetaDump, /g-sec-binding-1|g-ref-binding-1|gh-vault-binding-1|refreshed-g-tok/);

  const edgeTruncated = spire.sql.all<{ len: number }>(
    "SELECT length(body_text) AS len FROM messages WHERE message_id = 'edge-m1'",
  )[0]!;
  assert.equal(edgeTruncated.len, 16_384);

  // GET /api/contacts & owner-only POST /api/contacts
  const contactsRes = await worker.fetch(
    new Request('https://spire.example.com/api/contacts', { headers: { authorization: `Bearer ${readToken}` } }),
    env,
  );
  assert.equal(contactsRes.status, 200);
  const contactsJson = (await contactsRes.json()) as { contacts: Array<{ email: string; vipTier: number; name: string | null }> };
  assert.equal(contactsJson.contacts[0]?.email, 'vip@partner.example.org');
  assert.equal(contactsJson.contacts[0]?.vipTier, 2);

  assert.equal(
    (
      await worker.fetch(
        new Request('https://spire.example.com/api/contacts', {
          method: 'POST',
          headers: { authorization: `Bearer ${readToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ addr: 'vip@partner.example.org', vipTier: 0 }),
        }),
        env,
      )
    ).status,
    403,
  );

  const contactPostBad = await worker.fetch(
    new Request('https://spire.example.com/api/contacts', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ addr: 'not-an-email', vipTier: 1 }),
    }),
    env,
  );
  assert.equal(contactPostBad.status, 400);

  const contactPostOk = await worker.fetch(
    new Request('https://spire.example.com/api/contacts', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ addr: 'vip@partner.example.org', vipTier: 3 }),
    }),
    env,
  );
  assert.equal(contactPostOk.status, 200);
  const contactPostJson = (await contactPostOk.json()) as { ok: boolean; email: string; vipTier: number };
  assert.equal(contactPostJson.ok, true);
  assert.equal(contactPostJson.email, 'vip@partner.example.org');
  assert.equal(contactPostJson.vipTier, 3);

  const contactsAfter = (await (
    await worker.fetch(
      new Request('https://spire.example.com/api/contacts', { headers: { authorization: `Bearer ${readToken}` } }),
      env,
    )
  ).json()) as { contacts: Array<{ email: string; vipTier: number; name: string | null }> };
  assert.equal(contactsAfter.contacts[0]?.vipTier, 3);
  assert.equal(contactsAfter.contacts[0]?.name, contactsJson.contacts[0]?.name);

  // GET /api/persona & owner-only POST /api/persona
  const personaGet = await worker.fetch(
    new Request('https://spire.example.com/api/persona', { headers: { authorization: `Bearer ${readToken}` } }),
    env,
  );
  assert.equal(personaGet.status, 200);
  const personaData = (await personaGet.json()) as { persona: { styleMd: string; initiativesMd: string } };
  assert.equal(personaData.persona.styleMd, 'Concise, warm, and direct.');
  assert.equal(personaData.persona.initiativesMd, '- Ship S7 edge sync');

  const personaPost = await worker.fetch(
    new Request('https://spire.example.com/api/persona', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ styleAttunementPct: 94, standingReplies: { ack: 'Got it, thanks.' } }),
    }),
    env,
  );
  assert.equal(personaPost.status, 200);
  const updatedPersona = (await personaPost.json()) as { persona: { styleAttunementPct: number; styleMd: string } };
  assert.equal(updatedPersona.persona.styleAttunementPct, 94);
  assert.equal(updatedPersona.persona.styleMd, 'Concise, warm, and direct.');

  // GET /api/deck-purity: 3 personal (<old-msg>, <huge-recent>, edge-m1) + 1 marketing (edge-m2) = 75%
  const purityRes = await worker.fetch(
    new Request('https://spire.example.com/api/deck-purity', { headers: { authorization: `Bearer ${readToken}` } }),
    env,
  );
  assert.equal(purityRes.status, 200);
  const purityJson = (await purityRes.json()) as { deckPurityPct: number; humanCount: number; newsletterCount: number; totalCount: number };
  assert.equal(purityJson.humanCount, 3);
  assert.equal(purityJson.newsletterCount, 1);
  assert.equal(purityJson.totalCount, 4);
  assert.equal(purityJson.deckPurityPct, 75);

  // Owner-only POST /api/jokers + POST /api/rest-day
  const badJoker = await worker.fetch(
    new Request('https://spire.example.com/api/jokers', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jokers: ['not_a_joker'] }),
    }),
    env,
  );
  assert.equal(badJoker.status, 400);

  const goodJoker = await worker.fetch(
    new Request('https://spire.example.com/api/jokers', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jokers: ['dawn_shield', 'vip_beacon', 'voice_mirror', 'scroll_binder'] }),
    }),
    env,
  );
  assert.equal(goodJoker.status, 200);
  assert.deepEqual(((await goodJoker.json()) as { activeJokers: string[] }).activeJokers, ['dawn_shield', 'vip_beacon', 'voice_mirror']);

  const restAdd = await worker.fetch(
    new Request('https://spire.example.com/api/rest-day', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ date: '2026-12-13' }),
    }),
    env,
  );
  assert.equal(restAdd.status, 200);
  assert.deepEqual(((await restAdd.json()) as { restDays: string[] }).restDays, ['2026-12-13']);

  const restToggleOff = await worker.fetch(
    new Request('https://spire.example.com/api/rest-day', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ date: '2026-12-13' }),
    }),
    env,
  );
  assert.equal(restToggleOff.status, 200);
  assert.deepEqual(((await restToggleOff.json()) as { restDays: string[] }).restDays, []);

  for (const badDate of ['2026-12-13xyz', '2026-99-99', '2026-02-30']) {
    const badRest = await worker.fetch(
      new Request('https://spire.example.com/api/rest-day', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ date: badDate }),
      }),
      env,
    );
    assert.equal(badRest.status, 400, `Expected 400 for invalid rest day ${badDate}`);
  }
});

test('Edge DO drains Gmail overflow queue, recovers from expired historyId 404, cancels missing calendar events, and archives @removed Microsoft items', async () => {
  const ctx = createMemoryDurableContext();
  const b64u = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
  let phase: 'overflow' | 'expired404' | 'cancelled' | 'truncated20' = 'overflow';

  const googleFetch = (async (input: string | URL | Request) => {
    const u = String(input);
    if (u === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'g-tok-1', expires_in: 3600 }));
    }
    if (u.includes('/users/me/history?')) {
      if (phase === 'expired404') {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(
        JSON.stringify({
          historyId: '6002',
          history: [
            { messagesAdded: [{ message: { id: 'q-m1' } }, { message: { id: 'q-m2' } }, { message: { id: 'q-m3' } }] },
          ],
        }),
      );
    }
    if (u.includes('/users/me/messages?')) {
      return new Response(JSON.stringify({ messages: [{ id: 'backfill-1' }] }));
    }
    if (u.endsWith('/users/me/profile')) {
      return new Response(JSON.stringify({ emailAddress: 'owner@example.com', historyId: '7001' }));
    }
    if (u.includes('/users/me/messages/')) {
      const id = u.split('/messages/')[1]!.split('?')[0]!;
      return new Response(
        JSON.stringify({
          id,
          threadId: `th-${id}`,
          snippet: `Body for ${id}`,
          payload: {
            headers: [
              { name: 'From', value: 'alice@example.org' },
              { name: 'To', value: 'owner@example.com' },
              { name: 'Subject', value: `Subject ${id}` },
              { name: 'Date', value: '2026-12-12T10:00:00Z' },
            ],
            body: { data: b64u(`Plain text for ${id}`) },
            mimeType: 'text/plain',
          },
        }),
      );
    }
    const parsed = new URL(u);
    if (parsed.hostname === 'www.googleapis.com' && parsed.pathname === '/calendar/v3/calendars/primary/events') {
      if (phase === 'cancelled') {
        return new Response(JSON.stringify({ items: [] }));
      }
      const tomorrowStart = new Date(Date.now() + 24 * 3_600_000).toISOString();
      const tomorrowEnd = new Date(Date.now() + 25 * 3_600_000).toISOString();
      if (phase === 'truncated20') {
        const twentyItems = Array.from({ length: 20 }, (_, i) => ({
          id: `ev-top-${i + 1}`,
          summary: `Meeting ${i + 1}`,
          start: { dateTime: tomorrowStart, timeZone: 'UTC' },
          end: { dateTime: tomorrowEnd, timeZone: 'UTC' },
        }));
        return new Response(JSON.stringify({ items: twentyItems }));
      }
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'ev-cancel-me',
              summary: 'Soon Cancelled Meeting',
              start: { dateTime: tomorrowStart, timeZone: 'UTC' },
              end: { dateTime: tomorrowEnd, timeZone: 'UTC' },
            },
          ],
        }),
      );
    }
    if (parsed.hostname === 'people.googleapis.com') {
      return new Response(JSON.stringify({ connections: [] }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const spire = new AssistwenSpire(
    ctx,
    { GOOGLE_REFRESH_TOKEN: 'g-ref-1', GOOGLE_CLIENT_SECRET: 'g-sec-1' },
    undefined,
    googleFetch,
  );
  const env = makeEnv(spire);
  spire.sql.run(
    'INSERT INTO meta (key, value) VALUES (?, ?)',
    'provider_sync_config',
    JSON.stringify({
      provider: 'google',
      accountId: 'g-queue',
      address: 'owner@example.com',
      clientId: 'cid-1',
      historyId: '6000',
      maxMessages: 2,
    }),
  );

  // Tick 1: history returns 3 IDs, maxMessages=2 -> syncs 2, queues q-m3 in pendingMessageIds
  const tick1 = await (await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }))).json() as {
    syncedMessages: number;
    syncedEvents: number;
  };
  assert.equal(tick1.syncedMessages, 2);
  assert.equal(tick1.syncedEvents, 1);
  const cfgAfter1 = JSON.parse(
    spire.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'provider_sync_config'")[0]!.value,
  ) as { historyId: string; pendingMessageIds?: string[] };
  assert.equal(cfgAfter1.historyId, '6002');
  assert.deepEqual(cfgAfter1.pendingMessageIds, ['q-m3']);

  // Tick 2: drains queued q-m3 and clears pendingMessageIds
  const tick2 = await (await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }))).json() as {
    syncedMessages: number;
  };
  assert.equal(tick2.syncedMessages, 1);
  const cfgAfter2 = JSON.parse(
    spire.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'provider_sync_config'")[0]!.value,
  ) as { pendingMessageIds?: string[] };
  assert.equal(cfgAfter2.pendingMessageIds, undefined);

  // Tick 3: expired historyId 404 -> backfills + resets historyId from profile + cancels missing event
  phase = 'expired404';
  const tick3 = await (await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }))).json() as {
    syncedMessages: number;
  };
  assert.equal(tick3.syncedMessages, 1);
  const cfgAfter3 = JSON.parse(
    spire.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'provider_sync_config'")[0]!.value,
  ) as { historyId?: string };
  assert.equal(cfgAfter3.historyId, '7001');

  phase = 'cancelled';
  await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }));
  const cancelledRow = spire.sql.all<{ busy_status: string }>(
    "SELECT busy_status FROM calendar_events WHERE event_uid = 'ev-cancel-me'",
  )[0]!;
  assert.equal(cancelledRow.busy_status, 'cancelled');

  // 20-event (possibly truncated) Google Calendar response must NOT cancel existing stored event #21
  const keepStart = new Date(Date.now() + 36 * 3_600_000).toISOString();
  const keepEnd = new Date(Date.now() + 37 * 3_600_000).toISOString();
  spire.sql.run(
    `INSERT INTO calendar_events (account_id, provider, event_uid, title, start_at, end_at, tz, busy_status, attendees_json, updated_at)
     VALUES (?, 'google', 'ev-keep-21', 'Stored Event 21', ?, ?, 'UTC', 'busy', '[]', ?)`,
    'g-queue',
    keepStart,
    keepEnd,
    new Date().toISOString(),
  );
  phase = 'truncated20';
  await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }));
  const keptRow = spire.sql.all<{ busy_status: string }>(
    "SELECT busy_status FROM calendar_events WHERE event_uid = 'ev-keep-21'",
  )[0]!;
  assert.equal(keptRow.busy_status, 'busy');

  // Microsoft @removed archives message without overwriting body_text and respects maxpagesize without dropping page items
  const msCtx = createMemoryDurableContext();
  const preferHeaders: string[] = [];
  const msFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(input));
    if (parsed.hostname === 'login.microsoftonline.com' && parsed.pathname.endsWith('/oauth2/v2.0/token')) {
      return new Response(JSON.stringify({ access_token: 'ms-tok-1', expires_in: 3600 }));
    }
    if (parsed.hostname === 'graph.microsoft.com' && parsed.pathname.endsWith('/messages/delta')) {
      const headers = new Headers(init?.headers);
      const pref = headers.get('Prefer');
      if (pref) preferHeaders.push(pref);
      return new Response(
        JSON.stringify({
          value: [
            { id: 'ms-del-1', '@removed': { reason: 'deleted' } },
            { id: 'ms-keep-1', conversationId: 'cv1', from: { emailAddress: { address: 'a@example.org' } }, subject: 'Keep 1', bodyPreview: 'B1' },
            { id: 'ms-keep-2', conversationId: 'cv2', from: { emailAddress: { address: 'b@example.org' } }, subject: 'Keep 2', bodyPreview: 'B2' },
            { id: 'ms-keep-3', conversationId: 'cv3', from: { emailAddress: { address: 'c@example.org' } }, subject: 'Keep 3', bodyPreview: 'B3' },
          ],
          '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=done',
        }),
      );
    }
    if (parsed.hostname === 'graph.microsoft.com' && parsed.pathname.endsWith('/calendarView')) {
      return new Response(JSON.stringify({ value: [] }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const msSpire = new AssistwenSpire(
    msCtx,
    { MICROSOFT_REFRESH_TOKEN: 'ms-ref-1', MICROSOFT_CLIENT_SECRET: 'ms-sec-1' },
    undefined,
    msFetch,
  );
  const msEnv = makeEnv(msSpire);
  const ts = String(Math.floor(Date.now() / 1000));
  const seedMs = JSON.stringify({
    accountId: 'ms-1',
    address: 'owner@example.com',
    provider: 'microsoft',
    messages: [
      {
        messageId: 'ms-del-1',
        fromAddr: 'peer@example.org',
        toAddrs: ['owner@example.com'],
        subject: 'Keep body intact',
        date: '2026-12-12T10:00:00Z',
        folder: 'INBOX',
        bodyText: 'Important preserved text',
      },
    ],
  });
  await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': await signLinkPayload(msEnv.LINK_HMAC_SECRET, ts, seedMs) },
      body: seedMs,
    }),
    msEnv,
  );
  msSpire.sql.run(
    'INSERT INTO meta (key, value) VALUES (?, ?)',
    'provider_sync_config',
    JSON.stringify({ provider: 'microsoft', accountId: 'ms-1', address: 'owner@example.com', clientId: 'ms-cid', maxMessages: 2 }),
  );
  const msSyncRes = (await (await msSpire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }))).json()) as {
    syncedMessages: number;
  };
  assert.equal(preferHeaders[0], 'odata.maxpagesize=2');
  assert.equal(msSyncRes.syncedMessages, 3);
  const archivedRow = msSpire.sql.all<{ folder: string; body_text: string }>(
    "SELECT folder, body_text FROM messages WHERE message_id = 'ms-del-1'",
  )[0]!;
  assert.equal(archivedRow.folder, 'Archive');
  assert.equal(archivedRow.body_text, 'Important preserved text');
  void env;
});

test('AssistwenSpire archives sample rows idempotently across multiple cycles and reconciles legacy primary duplicates without losing unrelated rows', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx, {});
  const env = makeEnv(spire);
  const ts = String(Math.floor(Date.now() / 1000));

  const postSync = async (payload: Record<string, unknown>) => {
    const body = JSON.stringify(payload);
    const sig = await signLinkPayload(env.LINK_HMAC_SECRET, ts, body);
    const res = await worker.fetch(
      new Request('https://spire.example.com/link/sync', {
        method: 'POST',
        headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': sig },
        body,
      }),
      env,
    );
    assert.equal(res.status, 200);
    return (await res.json()) as { ok: boolean; syncedMessages: number };
  };

  // Seed legacy 'primary' batch with one overlapping Gmail message and one unrelated message.
  await postSync({
    accountId: 'primary',
    address: 'owner@example.com',
    provider: 'google',
    messages: [
      { messageId: '<overlap@example.com>', fromAddr: 'a@example.org', subject: 'Overlap', date: '2026-12-10T10:00:00Z', folder: 'INBOX' },
      { messageId: '<unrelated@example.com>', fromAddr: 'b@example.org', subject: 'Unrelated Legacy', date: '2026-12-10T09:00:00Z', folder: 'INBOX' },
    ],
  });

  // Cycle 1: upload sample batch with current timestamp, then sync older live mail under google:<addr>.
  await postSync({
    accountId: 'sample-demo',
    address: 'demo@example.com',
    provider: 'google',
    messages: [{ messageId: '<sample-1@example.com>', fromAddr: 'demo@example.org', subject: 'Sample 1', folder: 'INBOX' }],
  });
  await postSync({
    accountId: 'google:owner@example.com',
    address: 'owner@example.com',
    provider: 'google',
    reconcileLegacy: true,
    messages: [
      { messageId: '<overlap@example.com>', fromAddr: 'a@example.org', subject: 'Overlap', date: '2026-12-10T10:00:00Z', folder: 'INBOX' },
    ],
  });

  // Distinct secondary mailbox archiving a shared message must NOT hide active primary inbox mail.
  await postSync({
    accountId: 'primary',
    address: 'owner@example.com',
    provider: 'google',
    messages: [
      { messageId: '<shared-sec@example.com>', fromAddr: 's@example.org', subject: 'Shared Primary Active', date: '2026-12-10T11:00:00Z', folder: 'INBOX' },
    ],
  });
  await postSync({
    accountId: 'google:secondary@example.com',
    address: 'secondary@example.com',
    provider: 'google',
    messages: [
      { messageId: '<shared-sec@example.com>', fromAddr: 's@example.org', subject: 'Shared Secondary Archived', date: '2026-12-10T11:05:00Z', folder: 'Archive' },
    ],
  });

  // Synthetic per-folder fallback IDs (<uid-N@acct>) in different folders must never collapse.
  await postSync({
    accountId: 'primary',
    address: 'owner@example.com',
    provider: 'google',
    messages: [
      { messageId: '<uid-42@primary>', fromAddr: 'u1@example.org', subject: 'Inbox UID 42', date: '2026-12-10T12:00:00Z', folder: 'INBOX' },
      { messageId: '<uid-42@primary>', fromAddr: 'u2@example.org', subject: 'Work UID 42', date: '2026-12-10T11:55:00Z', folder: 'Work' },
    ],
  });

  // Cycle 2: re-upload sample batch and clean up again (must not fail on unique Archive index).
  await postSync({
    accountId: 'sample-demo',
    address: 'demo@example.com',
    provider: 'google',
    messages: [{ messageId: '<sample-1@example.com>', fromAddr: 'demo@example.org', subject: 'Sample 1', folder: 'INBOX' }],
  });
  await postSync({
    accountId: 'sample-demo',
    address: 'demo@example.com',
    provider: 'google',
    messages: [],
    removedMessageIds: ['<sample-1@example.com>'],
  });

  // Multi-folder archival on the same (account_id, message_id) must move one to 'Archive' and the rest to 'Archive#<id>'.
  await postSync({
    accountId: 'google:multi@example.com',
    address: 'multi@example.com',
    provider: 'google',
    messages: [
      { messageId: '<dual-folder@example.com>', fromAddr: 'c@example.org', subject: 'Dual', date: '2026-12-09T10:00:00Z', folder: 'INBOX' },
      { messageId: '<dual-folder@example.com>', fromAddr: 'c@example.org', subject: 'Dual', date: '2026-12-09T10:00:00Z', folder: 'Sent' },
    ],
  });
  await postSync({
    accountId: 'google:multi@example.com',
    address: 'multi@example.com',
    provider: 'google',
    messages: [],
    removedMessageIds: ['<dual-folder@example.com>'],
  });

  // Cycle 3: active (un-archived) sample-% rows stay suppressed behind live mail on both /api/hand and MCP list_hand.
  await postSync({
    accountId: 'sample-demo',
    address: 'demo@example.com',
    provider: 'google',
    messages: [{ messageId: '<sample-1@example.com>', fromAddr: 'demo@example.org', subject: 'Sample 1', folder: 'INBOX' }],
  });

  const handRes = await worker.fetch(
    new Request('https://spire.example.com/api/hand', {
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}` },
    }),
    env,
  );
  assert.equal(handRes.status, 200);
  const { hand } = (await handRes.json()) as { hand: Array<{ message_id: string }> };
  assert.deepEqual(
    hand.map((h) => h.message_id),
    ['<uid-42@primary>', '<uid-42@primary>', '<shared-sec@example.com>', '<overlap@example.com>', '<unrelated@example.com>'],
  );

  const mcpRes = await worker.fetch(
    new Request('https://spire.example.com/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'list_hand', arguments: { limit: 5 } },
      }),
    }),
    env,
  );
  assert.equal(mcpRes.status, 200);
  const mcpData = (await mcpRes.json()) as { result?: { content?: Array<{ text?: string }> } };
  const mcpHand = JSON.parse(mcpData.result?.content?.[0]?.text ?? '[]') as Array<{ message_id: string }>;
  assert.deepEqual(
    mcpHand.map((h) => h.message_id),
    ['<uid-42@primary>', '<uid-42@primary>', '<shared-sec@example.com>', '<overlap@example.com>', '<unrelated@example.com>'],
  );
});

test('Microsoft cron sync reconciles migrated primary copy so subsequent inbox removals do not resurface legacy mail', async () => {
  const ctx = createMemoryDurableContext();
  let removedStep = false;
  const msFetch = (async (input: string | URL | Request) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    if (u.hostname === 'login.microsoftonline.com') {
      return new Response(JSON.stringify({ access_token: 'ms-acc-mig', refresh_token: 'ms-ref-mig' }));
    }
    if (u.hostname === 'graph.microsoft.com' && u.pathname.endsWith('/delta')) {
      return new Response(
        JSON.stringify({
          value: removedStep
            ? [{ id: 'ms-mig-1', '@removed': { reason: 'deleted' } }]
            : [
                {
                  id: 'ms-mig-1',
                  conversationId: 'cv-mig-1',
                  from: { emailAddress: { address: 'peer@example.org' } },
                  subject: 'Migrated Message',
                  bodyPreview: 'Body',
                },
              ],
          '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=step2',
        }),
      );
    }
    if (u.hostname === 'graph.microsoft.com' && u.pathname.endsWith('/calendarView')) {
      return new Response(JSON.stringify({ value: [] }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const spire = new AssistwenSpire(ctx, { MICROSOFT_REFRESH_TOKEN: 'ms-ref-mig' }, undefined, msFetch);
  const env = makeEnv(spire);
  const ts = String(Math.floor(Date.now() / 1000));
  const legacyPayload = JSON.stringify({
    accountId: 'primary',
    address: 'owner@example.com',
    provider: 'microsoft',
    messages: [
      { messageId: 'ms-mig-1', fromAddr: 'peer@example.org', subject: 'Migrated Message', date: '2026-12-10T10:00:00Z', folder: 'INBOX' },
    ],
  });
  await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, legacyPayload) },
      body: legacyPayload,
    }),
    env,
  );

  spire.sql.run(
    'INSERT INTO meta (key, value) VALUES (?, ?)',
    'provider_sync_config',
    JSON.stringify({ provider: 'microsoft', accountId: 'ms-1', address: 'owner@example.com', clientId: 'ms-cid', maxMessages: 5 }),
  );
  // Step 1: cron sync under new accountId ms-1 while ms-mig-1 is active -> reconciles legacy 'primary' copy.
  await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }));
  // Step 2: Microsoft inbox delta removes ms-mig-1 -> neither ms-1 nor 'primary' resurfaces in hand.
  removedStep = true;
  await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }));

  const handRes = await worker.fetch(
    new Request('https://spire.example.com/api/hand', { headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}` } }),
    env,
  );
  assert.equal(handRes.status, 200);
  const { hand } = (await handRes.json()) as { hand: Array<{ message_id: string }> };
  assert.deepEqual(hand, []);
});

test('Microsoft cron sync normalizes non-UTC calendarView timestamps, paginates beyond 10 items, and skips cancellation when truncated', async () => {
  const nowMs = Date.now();
  const staleStartIso = new Date(nowMs + 12 * 60 * 60 * 1000).toISOString();
  const staleEndIso = new Date(nowMs + 13 * 60 * 60 * 1000).toISOString();
  const formatWallDateTime = (iso: string, timeZone: string): string => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(iso));
    const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? '00';
    const hh = get('hour') === '24' ? '00' : get('hour');
    return `${get('year')}-${get('month')}-${get('day')}T${hh}:${get('minute')}:${get('second')}.0000000`;
  };
  const denverStartIso = new Date(nowMs + 36 * 60 * 60 * 1000);
  denverStartIso.setUTCMinutes(0, 0, 0);
  const denverEndIso = new Date(denverStartIso.getTime() + 60 * 60 * 1000);
  const denverStartWall = formatWallDateTime(denverStartIso.toISOString(), 'America/Denver');
  const denverEndWall = formatWallDateTime(denverEndIso.toISOString(), 'America/Denver');

  let truncatedMode = false;
  let pageHits = 0;
  const calFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    if (u.hostname === 'login.microsoftonline.com') {
      return new Response(JSON.stringify({ access_token: 'ms-cal-tok', expires_in: 3600 }));
    }
    if (u.hostname === 'graph.microsoft.com' && u.pathname.endsWith('/delta')) {
      return new Response(
        JSON.stringify({
          value: [],
          '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=cal',
        }),
      );
    }
    if (u.hostname === 'graph.microsoft.com' && u.pathname.endsWith('/calendarView')) {
      pageHits += 1;
      if (truncatedMode) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: `ms-trunc-${pageHits}`,
                subject: `Trunc ${pageHits}`,
                showAs: 'busy',
                start: { dateTime: denverStartWall, timeZone: 'America/Denver' },
                end: { dateTime: denverEndWall, timeZone: 'America/Denver' },
              },
            ],
            '@odata.nextLink': `https://graph.microsoft.com/v1.0/me/calendarView?$skip=trunc-${pageHits}`,
          }),
        );
      }
      if (!u.searchParams.has('$skip')) {
        return new Response(
          JSON.stringify({
            value: Array.from({ length: 10 }, (_, idx) => ({
              id: `ms-ev-${idx + 1}`,
              subject: `Event ${idx + 1}`,
              showAs: 'busy',
              start: { dateTime: denverStartWall, timeZone: 'America/Denver' },
              end: { dateTime: denverEndWall, timeZone: 'America/Denver' },
            })),
            '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=10',
          }),
        );
      }
      return new Response(
        JSON.stringify({
          value: [11, 12].map((n) => ({
            id: `ms-ev-${n}`,
            subject: `Event ${n}`,
            showAs: 'busy',
            start: { dateTime: denverStartWall, timeZone: 'America/Denver' },
            end: { dateTime: denverEndWall, timeZone: 'America/Denver' },
          })),
        }),
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx, { MICROSOFT_REFRESH_TOKEN: 'ms-cal-ref' }, undefined, calFetch);
  const env = makeEnv(spire);
  const seedPayload = JSON.stringify({
    accountId: 'ms-cal',
    address: 'owner@example.com',
    provider: 'microsoft',
    events: [
      { eventUid: 'ms-stale', provider: 'microsoft', title: 'Removed', startAt: staleStartIso, endAt: staleEndIso, tz: 'UTC', busyStatus: 'busy' },
    ],
  });
  const ts = String(Math.floor(Date.now() / 1000));
  await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, seedPayload) },
      body: seedPayload,
    }),
    env,
  );
  spire.sql.run(
    'INSERT INTO meta (key, value) VALUES (?, ?)',
    'provider_sync_config',
    JSON.stringify({ provider: 'microsoft', accountId: 'ms-cal', address: 'owner@example.com', clientId: 'ms-cid' }),
  );

  // Case 1: complete multi-page sync (12 events > 10) keeps all 12 active in UTC and cancels only ms-stale.
  const res1 = (await (await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }))).json()) as {
    syncedEvents: number;
  };
  assert.equal(res1.syncedEvents, 12);
  const rows1 = spire.sql.all<{ event_uid: string; start_at: string; end_at: string; busy_status: string }>(
    "SELECT event_uid, start_at, end_at, busy_status FROM calendar_events WHERE account_id = 'ms-cal'",
  );
  const byUid1 = new Map(rows1.map((r) => [r.event_uid, r]));
  assert.equal(byUid1.get('ms-stale')?.busy_status, 'cancelled');
  for (let i = 1; i <= 12; i += 1) {
    assert.equal(byUid1.get(`ms-ev-${i}`)?.busy_status, 'busy');
    assert.equal(byUid1.get(`ms-ev-${i}`)?.start_at, denverStartIso.toISOString());
    assert.equal(byUid1.get(`ms-ev-${i}`)?.end_at, denverEndIso.toISOString());
  }

  // Case 2: truncated fetch (hits 10-page cap) skips cancelMissingWindowEvents so ms-ev-12 stays busy.
  truncatedMode = true;
  pageHits = 0;
  await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }));
  assert.equal(pageHits, 10);
  const keptRow = spire.sql.all<{ busy_status: string }>(
    "SELECT busy_status FROM calendar_events WHERE account_id = 'ms-cal' AND event_uid = 'ms-ev-12'",
  )[0]!;
  assert.equal(keptRow.busy_status, 'busy');
});

test('MCP fetch prefers active canonical rows over archived legacy primary copies and still falls back when archived', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx, {});
  const env = makeEnv(spire);
  const postSync = async (payload: Record<string, unknown>) => {
    const body = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await signLinkPayload(env.LINK_HMAC_SECRET, ts, body);
    const res = await worker.fetch(
      new Request('https://spire.example.com/link/sync', {
        method: 'POST',
        headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': sig, 'content-type': 'application/json' },
        body,
      }),
      env,
    );
    assert.equal(res.status, 200);
  };
  const callMcp = async (name: string, args: Record<string, unknown>) => {
    const res = await worker.fetch(
      new Request('https://spire.example.com/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }),
      env,
    );
    assert.equal(res.status, 200);
    const data = (await res.json()) as { result?: { content?: Array<{ text?: string }> } };
    return JSON.parse(data.result?.content?.[0]?.text ?? 'null');
  };

  await postSync({
    accountId: 'primary',
    address: 'owner@example.com',
    provider: 'google',
    messages: [
      {
        messageId: '<reconcile-fetch@example.com>',
        fromAddr: 'vip@example.org',
        subject: 'Fetch Preference',
        date: '2026-12-11T12:00:00Z',
        folder: 'INBOX',
        bodyText: 'Old legacy body',
      },
    ],
  });

  await postSync({
    accountId: 'google:owner@example.com',
    address: 'owner@example.com',
    provider: 'google',
    reconcileLegacy: true,
    messages: [
      {
        messageId: '<reconcile-fetch@example.com>',
        fromAddr: 'vip@example.org',
        subject: 'Fetch Preference',
        date: '2026-12-10T09:00:00Z',
        folder: 'INBOX',
        bodyText: 'Fresh canonical body',
      },
    ],
  });

  const hand = (await callMcp('list_hand', { limit: 5 })) as Array<{ message_id: string }>;
  assert.deepEqual(
    hand.map((h) => h.message_id),
    ['<reconcile-fetch@example.com>'],
  );

  const fetchedActive = (await callMcp('fetch', {
    id: 'assistwen://message/%3Creconcile-fetch%40example.com%3E',
  })) as {
    text: string;
    metadata: { accountId: string; folder: string; date: string };
  };
  assert.equal(fetchedActive.text, 'Fresh canonical body');
  assert.equal(fetchedActive.metadata.accountId, 'google:owner@example.com');
  assert.equal(fetchedActive.metadata.folder, 'INBOX');
  assert.equal(fetchedActive.metadata.date, '2026-12-10T09:00:00.000Z');

  await postSync({
    accountId: 'google:owner@example.com',
    address: 'owner@example.com',
    provider: 'google',
    messages: [],
    removedMessageIds: ['<reconcile-fetch@example.com>'],
  });

  const fetchedArchived = (await callMcp('fetch', {
    id: '<reconcile-fetch@example.com>',
  })) as {
    text: string;
    metadata: { accountId: string; folder: string };
  };
  assert.equal(fetchedArchived.text, 'Fresh canonical body');
  assert.equal(fetchedArchived.metadata.accountId, 'google:owner@example.com');
  assert.equal(fetchedArchived.metadata.folder, 'Archive');
});

test('MCP search returns row-qualified ids so fetch preserves searched body when IMAP and Gmail copies share messageId and date', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx, {});
  const env = makeEnv(spire);
  const postSync = async (payload: Record<string, unknown>) => {
    const body = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await signLinkPayload(env.LINK_HMAC_SECRET, ts, body);
    const res = await worker.fetch(
      new Request('https://spire.example.com/link/sync', {
        method: 'POST',
        headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': sig, 'content-type': 'application/json' },
        body,
      }),
      env,
    );
    assert.equal(res.status, 200);
  };
  const callMcpRaw = async (name: string, args: Record<string, unknown>) => {
    const res = await worker.fetch(
      new Request('https://spire.example.com/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }),
      env,
    );
    assert.equal(res.status, 200);
    return (await res.json()) as {
      result?: { content?: Array<{ text?: string }>; isError?: boolean };
      error?: { message?: string };
    };
  };

  await postSync({
    accountId: 'imap:owner@example.com',
    address: 'owner@example.com',
    provider: 'imap',
    messages: [
      {
        messageId: '<inv-nimbus@example.com>',
        fromAddr: 'billing@example.org',
        subject: 'Invoice #9910',
        date: '2026-12-10T10:00:00Z',
        folder: 'INBOX',
        bodyText: 'Invoice #9910 total 420 USD with reference Nimbus at the bottom of the full body.',
      },
    ],
  });

  await postSync({
    accountId: 'google:owner@example.com',
    address: 'owner@example.com',
    provider: 'google',
    messages: [
      {
        messageId: '<inv-nimbus@example.com>',
        fromAddr: 'billing@example.org',
        subject: 'Invoice #9910',
        date: '2026-12-10T10:00:00Z',
        folder: 'INBOX',
        bodyText: 'Invoice #9910 snippet SnippetTagOnly',
      },
    ],
  });

  const nimbusSearch = JSON.parse((await callMcpRaw('search', { query: 'Nimbus' })).result!.content![0]!.text!) as {
    results: Array<{ id: string; accountId: string }>;
  };
  assert.equal(nimbusSearch.results.length, 1);
  assert.equal(nimbusSearch.results[0]!.accountId, 'imap:owner@example.com');

  const nimbusFetch = JSON.parse((await callMcpRaw('fetch', { id: nimbusSearch.results[0]!.id })).result!.content![0]!.text!) as {
    text: string;
    metadata: { accountId: string };
  };
  assert.match(nimbusFetch.text, /Nimbus/);
  assert.equal(nimbusFetch.metadata.accountId, 'imap:owner@example.com');

  const snippetSearch = JSON.parse((await callMcpRaw('search', { query: 'SnippetTagOnly' })).result!.content![0]!.text!) as {
    results: Array<{ id: string; accountId: string }>;
  };
  assert.equal(snippetSearch.results.length, 1);
  assert.equal(snippetSearch.results[0]!.accountId, 'google:owner@example.com');

  const snippetFetch = JSON.parse((await callMcpRaw('fetch', { id: snippetSearch.results[0]!.id })).result!.content![0]!.text!) as {
    text: string;
    metadata: { accountId: string };
  };
  assert.match(snippetFetch.text, /SnippetTagOnly/);
  assert.equal(snippetFetch.metadata.accountId, 'google:owner@example.com');

  const unqualifiedFetch = JSON.parse((await callMcpRaw('fetch', { id: '<inv-nimbus@example.com>' })).result!.content![0]!.text!) as {
    text: string;
    metadata: { accountId: string };
  };
  assert.match(unqualifiedFetch.text, /Nimbus/);
  assert.equal(unqualifiedFetch.metadata.accountId, 'imap:owner@example.com');

  const bogusRowRes = await callMcpRaw('fetch', {
    id: 'assistwen://message/%3Cinv-nimbus%40example.com%3E?row=999999',
  });
  assert.equal(bogusRowRes.result?.isError, true);
  assert.match(
    bogusRowRes.result?.content?.[0]?.text ?? '',
    /Invalid tool arguments or store state/,
  );

  // Dual-spec 2026-07-28 envelopes vs legacy 2025-11-25 envelopes
  const postMcpRaw = async (body: unknown, headers: Record<string, string> = {}) => {
    const res = await worker.fetch(
      new Request('https://spire.example.com/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
          'content-type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(body),
      }),
      env,
    );
    return {
      status: res.status,
      json: (await res.json()) as {
        result?: Record<string, unknown>;
        error?: { code: number; message: string; data?: Record<string, unknown> };
      },
    };
  };
  const postMcp = async (body: unknown, headers: Record<string, string> = {}) => {
    const out = await postMcpRaw(body, headers);
    return out.json as { result: Record<string, unknown> };
  };

  const discover = await postMcp({ jsonrpc: '2.0', id: 1, method: 'server/discover' });
  assert.equal(discover.result.protocolVersion, '2026-07-28');
  assert.equal(discover.result.resultType, 'complete');
  assert.equal(discover.result.ttlMs, 0);
  assert.equal(discover.result.cacheScope, 'private');
  assert.ok(Array.isArray(discover.result.supportedProtocolVersions));
  const meta = discover.result._meta as Record<string, { name?: string; version?: string }>;
  assert.equal(meta?.['io.modelcontextprotocol/serverInfo']?.name, 'assistwen-spire-mcp');

  const initFallback = await postMcp({
    jsonrpc: '2.0',
    id: 10,
    method: 'initialize',
    params: { protocolVersion: '2026-07-28' },
  });
  assert.equal(initFallback.result.protocolVersion, '2025-11-25');

  const notifyAck = await worker.fetch(
    new Request('https://spire.example.com/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
        'content-type': 'application/json',
        'mcp-protocol-version': '2026-07-28',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    }),
    env,
  );
  assert.equal(notifyAck.status, 202);

  const modernHeaders = (method: string, name?: string): Record<string, string> => ({
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
    ...(name ? { 'mcp-name': name } : {}),
  });
  const modernMeta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' };
  const legacyHeaders = { 'mcp-protocol-version': '2025-11-25' };

  const modernPing = await postMcp(
    { jsonrpc: '2.0', id: 2, method: 'ping', params: { _meta: modernMeta } },
    modernHeaders('ping'),
  );
  assert.equal(modernPing.result.resultType, 'complete');
  const legacyPing = await postMcp({ jsonrpc: '2.0', id: 3, method: 'ping' }, legacyHeaders);
  assert.equal(legacyPing.result.resultType, undefined);

  const modernList = await postMcp(
    { jsonrpc: '2.0', id: 4, method: 'tools/list', params: { _meta: modernMeta } },
    modernHeaders('tools/list'),
  );
  assert.equal(modernList.result.resultType, 'complete');
  assert.equal(modernList.result.ttlMs, 0);
  assert.equal(modernList.result.cacheScope, 'private');
  const legacyList = await postMcp({ jsonrpc: '2.0', id: 11, method: 'tools/list' }, legacyHeaders);
  assert.equal(legacyList.result.resultType, undefined);

  const modernCall = await postMcp(
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'search', arguments: { query: 'Nimbus' }, _meta: modernMeta } },
    modernHeaders('tools/call', 'search'),
  );
  assert.equal(modernCall.result.resultType, 'complete');
  const modernB64Call = await postMcp(
    { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'search', arguments: { query: 'Nimbus' }, _meta: modernMeta } },
    modernHeaders('tools/call', `=?base64?${Buffer.from('search', 'utf8').toString('base64')}?=`),
  );
  assert.equal(modernB64Call.result.resultType, 'complete');

  const modernErrCall = await postMcp(
    { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'fetch', arguments: { id: 'assistwen://message/%3Cinv-nimbus%40example.com%3E?row=999999' }, _meta: modernMeta } },
    modernHeaders('tools/call', 'fetch'),
  );
  assert.equal(modernErrCall.result.resultType, 'complete');
  assert.equal(modernErrCall.result.isError, true);
  const legacyCall = await postMcp(
    { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'search', arguments: { query: 'Nimbus' } } },
    legacyHeaders,
  );
  assert.equal(legacyCall.result.resultType, undefined);

  const unsupported = await postMcpRaw(
    { jsonrpc: '2.0', id: 15, method: 'ping' },
    { 'mcp-protocol-version': '2099-01-01' },
  );
  assert.equal(unsupported.status, 400);
  assert.equal(unsupported.json.error?.code, -32022);
  assert.equal(unsupported.json.error?.data?.['requested'], '2099-01-01');

  const missingMethod = await postMcpRaw(
    { jsonrpc: '2.0', id: 16, method: 'tools/list', params: { _meta: modernMeta } },
    { 'mcp-protocol-version': '2026-07-28' },
  );
  assert.equal(missingMethod.status, 400);
  assert.equal(missingMethod.json.error?.code, -32020);

  const mismatchedName = await postMcpRaw(
    { jsonrpc: '2.0', id: 17, method: 'tools/call', params: { name: 'search', arguments: { query: 'Nimbus' }, _meta: modernMeta } },
    modernHeaders('tools/call', 'other_tool'),
  );
  assert.equal(mismatchedName.status, 400);
  assert.equal(mismatchedName.json.error?.code, -32020);

  const malformedB64Name = await postMcpRaw(
    { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'search', arguments: { query: 'Nimbus' }, _meta: modernMeta } },
    modernHeaders('tools/call', '=?base64?not_valid!!?='),
  );
  assert.equal(malformedB64Name.status, 400);
  assert.equal(malformedB64Name.json.error?.code, -32020);

  const batchOut = await postMcpRaw([
    { jsonrpc: '2.0', id: 18, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
    { jsonrpc: '2.0', id: 19, method: 'ping', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } } },
  ]);
  assert.equal(batchOut.status, 200);
  const batchArr = batchOut.json as unknown as Array<{ id: number; result?: Record<string, unknown>; error?: { code: number } }>;
  assert.equal(batchArr[0]?.result?.['protocolVersion'], '2025-11-25');
  assert.equal(batchArr[1]?.error?.code, -32022);
});

test('MCP suggest_calendar_slots stays read-only and propose_calendar_slots stages only explicitly selected slots after load review', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx, {});
  const env = makeEnv(spire);
  const readToken = await issueScopedToken(env, 'assistwen:read');
  const fullToken = await issueScopedToken(env, 'assistwen:read assistwen:propose');

  // Seed 5.5 hours of busy time (330m / 480m = 68.75%): a 30m slot crosses the 70% cap (360m / 480m = 75%).
  const ts = String(Math.floor(Date.now() / 1000));
  const seedBody = JSON.stringify({
    accountId: 'google:owner@example.com',
    address: 'owner@example.com',
    provider: 'google',
    messages: [],
    events: [
      {
        eventUid: 'ev-heavy-1',
        provider: 'google',
        title: 'Heavy Block',
        startAt: '2026-12-15T15:00:00Z',
        endAt: '2026-12-15T20:30:00Z',
        tz: 'UTC',
        busyStatus: 'busy',
      },
    ],
  });
  const seedRes = await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: {
        'x-assistwen-ts': ts,
        'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, seedBody),
      },
      body: seedBody,
    }),
    env,
  );
  assert.equal(seedRes.status, 200);

  const callTool = async (token: string, name: string, args: Record<string, unknown>) => {
    const res = await worker.fetch(
      new Request('https://spire.example.com/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }),
      env,
    );
    assert.equal(res.status, 200);
    return (await res.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
  };
  const approvalCount = () =>
    spire.sql.all<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM approval_queue')[0]!.cnt;

  // 1) Read-only discovery succeeds with assistwen:read, reports overCapWarning, writes 0 approval rows.
  const suggestRaw = await callTool(readToken, 'suggest_calendar_slots', {
    windowStart: '2026-12-15T15:00:00Z',
    windowEnd: '2026-12-15T23:00:00Z',
    durationMinutes: 30,
  });
  const suggested = JSON.parse(suggestRaw.result!.content![0]!.text!) as {
    slots: Array<{ id: string; startAt: string; endAt: string; overCapWarning: boolean }>;
    load: { busyMinutes: number; overCapWarning: boolean };
  };
  assert.equal(suggested.load.busyMinutes, 330);
  assert.equal(suggested.slots.length, 3);
  assert.equal(suggested.slots[1]!.overCapWarning, true);
  assert.equal(approvalCount(), 0);

  // 2) Calling propose_calendar_slots without explicit selection returns selection_required and writes 0 rows.
  const noSelRaw = await callTool(fullToken, 'propose_calendar_slots', {
    subject: 'Q4 Sync',
    fromAddr: 'guest@example.org',
    ownerAddr: 'owner@example.com',
    windowStart: '2026-12-15T15:00:00Z',
    windowEnd: '2026-12-15T23:00:00Z',
    durationMinutes: 30,
  });
  const noSel = JSON.parse(noSelRaw.result!.content![0]!.text!) as { staged: boolean; reason: string };
  assert.equal(noSel.staged, false);
  assert.equal(noSel.reason, 'selection_required');
  assert.equal(approvalCount(), 0);

  // 3) Over-cap selection without allowOverCap: true returns over_cap_review_required and writes 0 rows.
  const picked = suggested.slots[1]!;
  const overCapRaw = await callTool(fullToken, 'propose_calendar_slots', {
    subject: 'Q4 Sync',
    fromAddr: 'guest@example.org',
    ownerAddr: 'owner@example.com',
    windowStart: '2026-12-15T15:00:00Z',
    windowEnd: '2026-12-15T23:00:00Z',
    durationMinutes: 30,
    selectedSlotStart: picked.startAt,
  });
  const overCap = JSON.parse(overCapRaw.result!.content![0]!.text!) as {
    staged: boolean;
    reason: string;
    overCapWarning: boolean;
  };
  assert.equal(overCap.staged, false);
  assert.equal(overCap.reason, 'over_cap_review_required');
  assert.equal(overCap.overCapWarning, true);
  assert.equal(approvalCount(), 0);

  // 4) Non-candidate slot selection fails without writing rows.
  const badSlotRaw = await callTool(fullToken, 'propose_calendar_slots', {
    subject: 'Q4 Sync',
    fromAddr: 'guest@example.org',
    ownerAddr: 'owner@example.com',
    windowStart: '2026-12-15T15:00:00Z',
    windowEnd: '2026-12-15T23:00:00Z',
    durationMinutes: 30,
    selectedSlotStart: '2026-12-15T16:00:00Z',
    allowOverCap: true,
  });
  assert.equal(badSlotRaw.result?.isError, true);
  assert.equal(approvalCount(), 0);

  // 5) Accepted explicit over-cap selection stages exactly 1 row matching slots[1].
  const stagedRaw = await callTool(fullToken, 'propose_calendar_slots', {
    subject: 'Re: Q4 Sync',
    fromAddr: 'guest@example.org',
    extraAttendees: ['legal@example.org\r\nInjected: bad'],
    ownerAddr: 'owner@example.com',
    windowStart: '2026-12-15T15:00:00Z',
    windowEnd: '2026-12-15T23:00:00Z',
    durationMinutes: 30,
    selectedSlotStart: picked.startAt,
    allowOverCap: true,
  });
  const staged = JSON.parse(stagedRaw.result!.content![0]!.text!) as {
    id: string;
    staged: boolean;
    digestSha256: string;
    proposal: { startAt: string; endAt: string; title: string; attendees: string[] };
  };
  assert.equal(staged.staged, true);
  assert.equal(staged.proposal.startAt, picked.startAt);
  assert.equal(staged.proposal.endAt, picked.endAt);
  assert.equal(staged.proposal.title, 'Q4 Sync');
  assert.deepEqual(staged.proposal.attendees, ['guest@example.org', 'legal@example.org  injected: bad', 'owner@example.com']);
  assert.equal(approvalCount(), 1);
  const row = spire.sql.all<{ kind: string; payload_text: string; digest_sha256: string }>(
    'SELECT kind, payload_text, digest_sha256 FROM approval_queue WHERE id = ?',
    staged.id,
  )[0]!;
  assert.equal(row.kind, 'calendar');
  assert.equal(row.digest_sha256, staged.digestSha256);
  assert.equal(
    row.payload_text,
    `Event: Q4 Sync\nWhen: ${picked.startAt} to ${picked.endAt}\nAttendees: guest@example.org, legal@example.org  injected: bad, owner@example.com`,
  );

  // 6) Under-cap day stages explicitly selected slot without requiring allowOverCap.
  const underCapSuggestRaw = await callTool(readToken, 'suggest_calendar_slots', {
    windowStart: '2026-12-16T15:00:00Z',
    windowEnd: '2026-12-16T23:00:00Z',
    durationMinutes: 30,
  });
  const underCapSuggest = JSON.parse(underCapSuggestRaw.result!.content![0]!.text!) as {
    slots: Array<{ id: string; startAt: string; endAt: string; overCapWarning: boolean }>;
  };
  assert.equal(underCapSuggest.slots[1]!.overCapWarning, false);
  const underCapStageRaw = await callTool(fullToken, 'propose_calendar_slots', {
    subject: 'Followup',
    fromAddr: 'peer@example.org',
    ownerAddr: 'owner@example.com',
    windowStart: '2026-12-16T15:00:00Z',
    windowEnd: '2026-12-16T23:00:00Z',
    durationMinutes: 30,
    selectedSlotId: underCapSuggest.slots[1]!.id,
  });
  const underCapStage = JSON.parse(underCapStageRaw.result!.content![0]!.text!) as {
    staged: boolean;
    proposal: { startAt: string };
  };
  assert.equal(underCapStage.staged, true);
  assert.equal(underCapStage.proposal.startAt, underCapSuggest.slots[1]!.startAt);
  assert.equal(approvalCount(), 2);
});

test('OAuth DCR rejects registration #33 with HTTP 429 and preserves existing paired clients', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx, {});
  const env = makeEnv(spire);

  let firstClientId = '';
  for (let i = 1; i <= 32; i += 1) {
    const res = await worker.fetch(
      new Request('https://spire.example.com/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: ['http://127.0.0.1:4557/callback'],
          client_name: `Paired Client ${i}`,
        }),
      }),
      env,
    );
    assert.equal(res.status, 201, `expected 201 for client ${i}`);
    const body = (await res.json()) as { client_id: string };
    if (i === 1) firstClientId = body.client_id;
  }

  const overflowRes = await worker.fetch(
    new Request('https://spire.example.com/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        redirect_uris: ['http://127.0.0.1:4557/callback'],
        client_name: 'Overflow Client 33',
      }),
    }),
    env,
  );
  assert.equal(overflowRes.status, 429);
  const overflowBody = (await overflowRes.json()) as { error: string };
  assert.equal(overflowBody.error, 'too_many_requests');

  const countRow = spire.sql.all<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM meta WHERE key LIKE 'oauth_client:%'",
  )[0]!;
  assert.equal(countRow.cnt, 32);

  // Updating an existing client ID succeeds at capacity without eviction.
  const existingClient = spire.getDcrClient(firstClientId);
  assert.ok(existingClient);
  spire.saveDcrClient({ ...existingClient, clientName: 'Paired Client 1 Updated' });
  assert.equal(spire.getDcrClient(firstClientId)?.clientName, 'Paired Client 1 Updated');

  // Client #1 can still complete /authorize + /token exchange cleanly.
  const verifier = 'dcr_cap_verifier_abcdefghijklmnopqrstuvwxyz_0123456789';
  const challenge = await computePkceChallenge(verifier);
  const authRes = await worker.fetch(
    new Request('https://spire.example.com/authorize', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.MCP_BEARER_TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        clientId: firstClientId,
        redirectUri: 'http://127.0.0.1:4557/callback',
        codeChallenge: challenge,
        scope: 'assistwen:read',
      }),
    }),
    env,
  );
  assert.equal(authRes.status, 200);
  const { code } = (await authRes.json()) as { code: string };
  const tokRes = await worker.fetch(
    new Request('https://spire.example.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: firstClientId,
        redirect_uri: 'http://127.0.0.1:4557/callback',
        code_verifier: verifier,
      }).toString(),
    }),
    env,
  );
  assert.equal(tokRes.status, 200);
  const tokBody = (await tokRes.json()) as { token_type: string; scope: string; access_token: string };
  assert.equal(tokBody.token_type, 'Bearer');
  assert.equal(tokBody.scope, 'assistwen:read');
  assert.ok(tokBody.access_token.length > 10);
});

test('AssistwenSpire keeps Gmail historyId unchanged on page-2 failure and advances only after all history pages succeed', async () => {
  const ctx = createMemoryDurableContext();
  const b64u = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
  let failPage2 = true;

  const mockFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    if (u.hostname === 'oauth2.googleapis.com' && u.pathname === '/token') {
      return new Response(JSON.stringify({ access_token: 'g-hist-tok', expires_in: 3600 }));
    }
    if (u.pathname.endsWith('/users/me/history')) {
      if (!u.searchParams.has('pageToken')) {
        return new Response(
          JSON.stringify({
            historyId: '300',
            nextPageToken: 'second',
            history: [{ messagesAdded: [{ message: { id: 'hist-a' } }] }],
          }),
        );
      }
      if (failPage2) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          historyId: '305',
          history: [{ messagesAdded: [{ message: { id: 'hist-b' } }] }],
        }),
      );
    }
    if (u.pathname.includes('/users/me/messages/')) {
      const id = u.pathname.split('/messages/')[1]!;
      return new Response(
        JSON.stringify({
          id,
          threadId: `th-${id}`,
          snippet: `Msg ${id}`,
          payload: {
            headers: [
              { name: 'From', value: 'peer@example.org' },
              { name: 'To', value: 'owner@example.com' },
              { name: 'Subject', value: `Subject ${id}` },
              { name: 'Date', value: '2026-12-16T10:00:00Z' },
            ],
            body: { data: b64u(`Body ${id}`) },
            mimeType: 'text/plain',
          },
        }),
      );
    }
    if (u.hostname === 'www.googleapis.com' && u.pathname.endsWith('/events')) {
      return new Response(JSON.stringify({ items: [] }));
    }
    if (u.hostname === 'people.googleapis.com') {
      return new Response(JSON.stringify({ connections: [] }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const spire = new AssistwenSpire(
    ctx,
    { GOOGLE_REFRESH_TOKEN: 'g-ref-hist', GOOGLE_CLIENT_SECRET: 'g-sec-hist' },
    undefined,
    mockFetch,
  );
  spire.sql.run(
    'INSERT INTO meta (key, value) VALUES (?, ?)',
    'provider_sync_config',
    JSON.stringify({
      provider: 'google',
      accountId: 'g-hist',
      address: 'owner@example.com',
      clientId: 'cid-hist',
      historyId: '250',
      maxMessages: 10,
    }),
  );

  // Page 2 failure must abort before committing historyId=300 or partial messages.
  await assert.rejects(() =>
    spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' })),
  );
  const cfgAfterFail = JSON.parse(
    spire.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'provider_sync_config'")[0]!.value,
  ) as { historyId: string };
  assert.equal(cfgAfterFail.historyId, '250');
  assert.equal(spire.sql.all<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM messages')[0]!.cnt, 0);

  // Once page 2 succeeds, both hist-a and hist-b are ingested and historyId advances to 305.
  failPage2 = false;
  const okRes = (await (
    await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }))
  ).json()) as { ok: boolean; syncedMessages: number };
  assert.equal(okRes.ok, true);
  assert.equal(okRes.syncedMessages, 2);
  const cfgAfterOk = JSON.parse(
    spire.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'provider_sync_config'")[0]!.value,
  ) as { historyId: string };
  assert.equal(cfgAfterOk.historyId, '305');
  const rows = spire.sql.all<{ message_id: string }>('SELECT message_id FROM messages ORDER BY message_id ASC');
  assert.deepEqual(rows.map((r) => r.message_id), ['hist-a', 'hist-b']);
});

test('Gmail initial and expired-cursor recovery captures profile historyId before backfill and recovers interleaved arrivals', async () => {
  const b64u = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

  for (const mode of ['initial', 'expired404'] as const) {
    const ctx = createMemoryDurableContext();
    const order: string[] = [];
    let failBackfill = true;
    let phase: 'recovery' | 'replay' = 'recovery';

    const mockFetch = (async (input: string | URL | Request) => {
      const u = new URL(String(input));
      if (u.hostname === 'oauth2.googleapis.com' && u.pathname === '/token') {
        return new Response(JSON.stringify({ access_token: 'g-rec-tok', expires_in: 3600 }));
      }
      if (u.pathname.endsWith('/users/me/history')) {
        order.push(`history:${u.searchParams.get('startHistoryId')}`);
        if (phase === 'recovery') {
          return new Response('Not Found', { status: 404 });
        }
        assert.equal(u.searchParams.get('startHistoryId'), '8000');
        return new Response(
          JSON.stringify({
            historyId: '8001',
            history: [
              { messagesAdded: [{ message: { id: 'm-snap' } }, { message: { id: 'm-interleaved' } }] },
            ],
          }),
        );
      }
      if (u.pathname.endsWith('/users/me/profile')) {
        order.push('profile');
        return new Response(JSON.stringify({ emailAddress: 'owner@example.com', historyId: '8000' }));
      }
      if (u.pathname.endsWith('/users/me/messages')) {
        order.push('list');
        if (failBackfill) {
          return new Response('Service Unavailable', { status: 503 });
        }
        return new Response(JSON.stringify({ messages: [{ id: 'm-snap' }] }));
      }
      if (u.pathname.includes('/users/me/messages/')) {
        const id = u.pathname.split('/messages/')[1]!;
        order.push(`get:${id}`);
        return new Response(
          JSON.stringify({
            id,
            threadId: `th-${id}`,
            snippet: `Msg ${id}`,
            payload: {
              headers: [
                { name: 'From', value: 'peer@example.org' },
                { name: 'To', value: 'owner@example.com' },
                { name: 'Subject', value: `Subject ${id}` },
                { name: 'Date', value: '2026-12-16T12:00:00Z' },
              ],
              body: { data: b64u(`Body ${id}`) },
              mimeType: 'text/plain',
            },
          }),
        );
      }
      if (u.hostname === 'www.googleapis.com' && u.pathname.endsWith('/events')) {
        return new Response(JSON.stringify({ items: [] }));
      }
      if (u.hostname === 'people.googleapis.com') {
        return new Response(JSON.stringify({ connections: [] }));
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const spire = new AssistwenSpire(
      ctx,
      { GOOGLE_REFRESH_TOKEN: 'g-ref-rec', GOOGLE_CLIENT_SECRET: 'g-sec-rec' },
      undefined,
      mockFetch,
    );
    const seedCfg: Record<string, unknown> = {
      provider: 'google',
      accountId: `g-${mode}`,
      address: 'owner@example.com',
      clientId: 'cid-rec',
      maxMessages: 10,
    };
    if (mode === 'expired404') seedCfg['historyId'] = '7500';
    spire.sql.run('INSERT INTO meta (key, value) VALUES (?, ?)', 'provider_sync_config', JSON.stringify(seedCfg));

    // 1) Backfill failure must NOT commit the replacement cursor 8000.
    await assert.rejects(() =>
      spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' })),
    );
    const cfgAfterFail = JSON.parse(
      spire.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'provider_sync_config'")[0]!.value,
    ) as { historyId?: string };
    assert.equal(cfgAfterFail.historyId, mode === 'expired404' ? '7500' : undefined, `${mode}: failed backfill must not advance cursor`);
    assert.ok(order.indexOf('profile') >= 0 && order.indexOf('profile') < order.indexOf('list'), `${mode}: profile must precede messages.list`);

    // 2) Successful recovery commits 8000 captured before list/get.
    order.length = 0;
    failBackfill = false;
    await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }));
    assert.ok(order.indexOf('profile') >= 0 && order.indexOf('profile') < order.indexOf('list'), `${mode}: profile must precede messages.list`);
    const cfgAfterRecovery = JSON.parse(
      spire.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'provider_sync_config'")[0]!.value,
    ) as { historyId?: string };
    assert.equal(cfgAfterRecovery.historyId, '8000');

    // 3) Next tick replays history from 8000, recovers m-interleaved, and deduplicates m-snap.
    phase = 'replay';
    await spire.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }));
    const cfgAfterReplay = JSON.parse(
      spire.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'provider_sync_config'")[0]!.value,
    ) as { historyId?: string };
    assert.equal(cfgAfterReplay.historyId, '8001');
    const rows = spire.sql.all<{ message_id: string }>('SELECT message_id FROM messages ORDER BY message_id ASC');
    assert.deepEqual(rows.map((r) => r.message_id), ['m-interleaved', 'm-snap']);
  }
});

test('Worker MCP sender_history enforces exact normalized recipient matching (#108)', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx);
  spire.sql.run("INSERT INTO accounts (id, address, kind) VALUES ('primary', 'owner@example.com', 'google')");
  const insertMsg = (id: string, fromAddr: string, toAddrs: string, isFromOwner: number) => {
    spire.sql.run(
      `INSERT INTO messages (account_id, message_id, thread_key, from_addr, to_addrs, subject, date, folder, is_from_owner, body_text)
       VALUES ('primary', ?, 't', ?, ?, 'subj', '2026-12-10T10:00:00Z', 'Sent', ?, 'body')`,
      id,
      fromAddr,
      toAddrs,
      isFromOwner,
    );
  };
  insertMsg('<exact@x>', 'owner@example.com', JSON.stringify(['  Bob@Example.com  ']), 1);
  insertMsg('<prefix@x>', 'owner@example.com', JSON.stringify(['evilbob@example.com']), 1);
  insertMsg('<suffix@x>', 'owner@example.com', JSON.stringify(['bob@example.com.attacker.example']), 1);
  insertMsg('<malformed@x>', 'owner@example.com', 'bob@example.com', 1);

  const callSenderHistory = async (address: string) => {
    const res = await handleMcpRequest(
      spire.sql,
      new Request('https://spire.example.com/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'sender_history', arguments: { address } },
        }),
      }),
    );
    const body = (await res.json()) as { result: { content: Array<{ text: string }> } };
    return JSON.parse(body.result.content[0]!.text) as Array<{ message_id: string }>;
  };

  assert.deepEqual((await callSenderHistory('bob@example.com')).map((r) => r.message_id), ['<exact@x>']);
  assert.deepEqual((await callSenderHistory('BOB@EXAMPLE.COM')).map((r) => r.message_id), ['<exact@x>']);
  assert.deepEqual(await callSenderHistory('%'), []);
  assert.deepEqual(await callSenderHistory('_'), []);
  assert.deepEqual(await callSenderHistory('b_b@example.com'), []);
  assert.deepEqual(await callSenderHistory('bob%@example.com'), []);
});

test('Worker MCP clampFiniteInt and limit/durationMinutes reject NaN, Infinity, and out-of-range inputs (#109)', async () => {
  assert.equal(clampFiniteInt(Number.NaN, 1, 100, 25), 25);
  assert.equal(clampFiniteInt(Number.POSITIVE_INFINITY, 1, 100, 25), 25);
  assert.equal(clampFiniteInt(Number.NEGATIVE_INFINITY, 1, 100, 25), 25);
  assert.equal(clampFiniteInt('10', 1, 100, 25), 25);
  assert.equal(clampFiniteInt(null, 1, 100, 25), 25);
  assert.equal(clampFiniteInt(0, 1, 100, 25), 1);
  assert.equal(clampFiniteInt(-5, 1, 100, 25), 1);
  assert.equal(clampFiniteInt(999, 1, 100, 25), 100);
  assert.equal(clampFiniteInt(12.9, 1, 100, 25), 12);

  // Also test non-JSON-serialized NaN/Infinity directly through Request.json override.
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx);
  spire.sql.run("INSERT INTO accounts (id, address, kind) VALUES ('primary', 'owner@example.com', 'google')");
  for (let i = 0; i < 30; i++) {
    spire.sql.run(
      `INSERT INTO messages (account_id, message_id, thread_key, from_addr, to_addrs, subject, date, folder, is_from_owner, body_text, sender_class)
       VALUES ('primary', ?, 't', 'alice@example.org', '["owner@example.com"]', ?, '2026-12-10T10:00:00Z', 'INBOX', 0, 'budget update', 'personal')`,
      `<lim-${i}@x>`,
      `Budget ${i}`,
    );
  }

  const callWithRawArgs = async (name: string, args: Record<string, unknown>) => {
    const req = new Request('https://spire.example.com/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    Object.defineProperty(req, 'json', {
      value: async () => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const res = await handleMcpRequest(spire.sql, req);
    const body = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    assert.equal(body.result.isError, undefined, `${name} should not error`);
    return JSON.parse(body.result.content[0]!.text) as unknown;
  };

  for (const badVal of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const searchMsgRows = (await callWithRawArgs('search_messages', { query: 'budget', limit: badVal })) as unknown[];
    assert.equal(searchMsgRows.length, 25);
    const searchRes = (await callWithRawArgs('search', { query: 'budget', limit: badVal })) as { results: unknown[] };
    assert.equal(searchRes.results.length, 25);
    const handRows = (await callWithRawArgs('list_hand', { limit: badVal })) as unknown[];
    assert.equal(handRows.length, 5);
    const calRes = (await callWithRawArgs('suggest_calendar_slots', {
      windowStart: '2026-12-15T15:00:00Z',
      windowEnd: '2026-12-15T23:00:00Z',
      durationMinutes: badVal,
    })) as { slots: Array<{ startAt: string; endAt: string }> };
    assert.ok(calRes.slots.length > 0);
    const firstDurMins = (Date.parse(calRes.slots[0]!.endAt) - Date.parse(calRes.slots[0]!.startAt)) / 60_000;
    assert.equal(firstDurMins, 30);
  }
  const hugeSearch = (await callWithRawArgs('search_messages', { query: 'budget', limit: 9999 })) as unknown[];
  assert.equal(hugeSearch.length, 30);
  const lowSearch = (await callWithRawArgs('search_messages', { query: 'budget', limit: -10 })) as unknown[];
  assert.equal(lowSearch.length, 1);
});

test('/link/sync, /link/publish, and /link/decide return HTTP 400 on malformed JSON or invalid approval payloads (#110)', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx);
  const env = makeEnv(spire);
  const ts = String(Math.floor(Date.now() / 1000));
  const postSigned = async (pathname: string, body: string) =>
    worker.fetch(
      new Request(`https://spire.example.com${pathname}`, {
        method: 'POST',
        headers: { 'x-assistwen-ts': ts, 'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, body) },
        body,
      }),
      env,
    );

  const counts = () => ({
    messages: spire.sql.all<{ c: number }>('SELECT COUNT(*) AS c FROM messages')[0]!.c,
    approvals: spire.sql.all<{ c: number }>('SELECT COUNT(*) AS c FROM approval_queue')[0]!.c,
  });

  // Malformed JSON and non-object payloads across all three /link/* mutation routes.
  for (const route of ['/link/sync', '/link/publish', '/link/decide']) {
    for (const badBody of ['{bad', '[]', 'null', '"str"']) {
      const res = await postSigned(route, badBody);
      assert.equal(res.status, 400, `${route} should reject ${badBody}`);
      const payload = (await res.json()) as { ok: boolean; error: string };
      assert.equal(payload.ok, false);
      assert.ok(payload.error);
    }
  }

  const validDigest = 'a'.repeat(64);
  const badApprovals: Array<Record<string, unknown>> = [
    { kind: 'reply', title: 'Missing id', payloadText: 'Body', digestSha256: validDigest },
    { id: '  ', kind: 'reply', title: 'Blank id', payloadText: 'Body', digestSha256: validDigest },
    { id: 'ap-1', kind: 'delete', title: 'Bad kind', payloadText: 'Body', digestSha256: validDigest },
    { id: 'ap-2', kind: 'reply', title: '  ', payloadText: 'Body', digestSha256: validDigest },
    { id: 'ap-3', kind: 'reply', title: 'No body', payloadText: '   ', digestSha256: validDigest },
    { id: 'ap-4', kind: 'reply', title: 'Short digest', payloadText: 'Body', digestSha256: 'abc123' },
    { id: 'ap-5', kind: 'reply', title: 'Non-hex digest', payloadText: 'Body', digestSha256: 'g'.repeat(64) },
    { id: 'ap-6', kind: 'reply', title: 'Bad recall', payloadText: 'Body', digestSha256: validDigest, recallUntil: 'not-a-date' },
  ];
  for (const bad of badApprovals) {
    const res = await postSigned('/link/publish', JSON.stringify(bad));
    assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(bad)}`);
    const payload = (await res.json()) as { ok: boolean; error: string };
    assert.equal(payload.ok, false);
    assert.equal(payload.error, 'invalid_approval');
  }
  assert.deepEqual(counts(), { messages: 0, approvals: 0 });

  // Valid approval payload succeeds and inserts one pending row with lowercase digest.
  const okRes = await postSigned(
    '/link/publish',
    JSON.stringify({
      id: 'ap-ok',
      kind: 'reply',
      title: 'Valid Reply',
      payloadText: 'Confirmed.',
      digestSha256: 'A'.repeat(64),
      recallUntil: '2026-12-26T00:00:00Z',
    }),
  );
  assert.equal(okRes.status, 200);
  const inserted = spire.sql.all<{ id: string; digest_sha256: string; state: string }>(
    'SELECT id, digest_sha256, state FROM approval_queue WHERE id = ?',
    'ap-ok',
  );
  assert.equal(inserted.length, 1);
  assert.deepEqual(
    { id: inserted[0]!.id, digest_sha256: inserted[0]!.digest_sha256, state: inserted[0]!.state },
    { id: 'ap-ok', digest_sha256: validDigest, state: 'pending' },
  );
});

test('GET /api/calendar separates display cap from complete scheduling-window busy query with ongoing, upcoming, and offset events (#83)', async (t) => {
  const fixedNowMs = Date.parse('2026-12-30T16:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: fixedNowMs });
  t.after(() => t.mock.timers.reset());

  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx);
  const env = makeEnv(spire);
  const ts = String(Math.floor(fixedNowMs / 1000));

  const historicalEvents = Array.from({ length: 25 }, (_, i) => {
    const day = String(i + 1).padStart(2, '0');
    return {
      eventUid: `ev-old-${day}`,
      provider: 'google',
      title: `Old Event ${day}`,
      startAt: `2026-01-${day}T15:00:00Z`,
      endAt: `2026-01-${day}T15:30:00Z`,
    };
  });
  const ongoingEvent = {
    eventUid: 'ev-ongoing',
    provider: 'google',
    title: 'Ongoing Multi-Day Event',
    startAt: '2026-12-27T12:00:00Z',
    endAt: '2026-12-30T16:10:00Z',
  };
  const upcomingUtcEvent = {
    eventUid: 'ev-upcoming-utc',
    provider: 'google',
    title: 'Upcoming UTC Block',
    startAt: '2026-12-30T18:00:00Z',
    endAt: '2026-12-30T18:30:00Z',
  };
  const syncBody = JSON.stringify({
    accountId: 'gcal',
    address: 'owner@example.com',
    provider: 'google',
    events: [...historicalEvents, ongoingEvent, upcomingUtcEvent],
  });
  const syncRes = await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: {
        'x-assistwen-ts': ts,
        'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, syncBody),
      },
      body: syncBody,
    }),
    env,
  );
  assert.equal(syncRes.status, 200);

  // Legacy non-UTC offset row inserted directly to verify offset normalization inside scheduling window.
  const offsetEvent = {
    startAt: '2026-12-30T09:45:00-07:00',
    endAt: '2026-12-30T10:15:00-07:00',
  };
  spire.sql.run(
    `INSERT INTO calendar_events (account_id, provider, event_uid, title, start_at, end_at, tz, busy_status, attendees_json, updated_at)
     VALUES ('gcal', 'google', 'ev-legacy-offset', 'Legacy Offset Meeting', ?, ?, 'America/Denver', 'busy', '[]', ?)`,
    offsetEvent.startAt,
    offsetEvent.endAt,
    new Date(fixedNowMs).toISOString(),
  );

  const calRes = await worker.fetch(
    new Request('https://spire.example.com/api/calendar', {
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}` },
    }),
    env,
  );
  assert.equal(calRes.status, 200);
  const calJson = (await calRes.json()) as {
    events: Array<{ event_uid: string }>;
    slots: Array<{ startAt: string; endAt: string }>;
  };
  assert.equal(calJson.events.length, 24);
  assert.equal(calJson.slots.length, 3);

  const bufferMs = 15 * 60_000;
  const blocked = [ongoingEvent, offsetEvent, upcomingUtcEvent].map((ev) => ({
    start: Date.parse(ev.startAt) - bufferMs,
    end: Date.parse(ev.endAt) + bufferMs,
  }));
  for (const slot of calJson.slots) {
    const s = Date.parse(slot.startAt);
    const e = Date.parse(slot.endAt);
    for (const b of blocked) {
      assert.equal(s < b.end && b.start < e, false, `slot ${slot.startAt}-${slot.endAt} overlapped buffered busy window`);
    }
  }
  assert.equal(calJson.slots[0]!.startAt, '2026-12-30T19:00:00.000Z');
});

test('GET /api/calendar respects trailing buffer from an event ending just before window start despite >24 historical rows (#83)', async (t) => {
  const fixedNowMs = Date.parse('2026-12-30T16:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: fixedNowMs });
  t.after(() => t.mock.timers.reset());

  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx);
  const env = makeEnv(spire);
  const ts = String(Math.floor(fixedNowMs / 1000));

  const historicalEvents = Array.from({ length: 25 }, (_, i) => {
    const day = String(i + 1).padStart(2, '0');
    return {
      eventUid: `ev-hist-${day}`,
      provider: 'google',
      title: `Historical ${day}`,
      startAt: `2026-01-${day}T15:00:00Z`,
      endAt: `2026-01-${day}T15:30:00Z`,
    };
  });
  const syncBody = JSON.stringify({
    accountId: 'gcal',
    address: 'owner@example.com',
    provider: 'google',
    events: [
      ...historicalEvents,
      {
        eventUid: 'ev-just-before',
        provider: 'google',
        title: 'Buffer Spillover Meeting',
        startAt: '2026-12-30T15:25:00Z',
        endAt: '2026-12-30T15:55:00Z',
      },
    ],
  });
  const syncRes = await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: {
        'x-assistwen-ts': ts,
        'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, syncBody),
      },
      body: syncBody,
    }),
    env,
  );
  assert.equal(syncRes.status, 200);

  const calRes = await worker.fetch(
    new Request('https://spire.example.com/api/calendar', {
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}` },
    }),
    env,
  );
  assert.equal(calRes.status, 200);
  const calJson = (await calRes.json()) as {
    events: Array<{ event_uid: string }>;
    slots: Array<{ startAt: string; endAt: string }>;
  };
  assert.equal(calJson.events.length, 24);
  assert.equal(calJson.slots.length, 3);
  assert.equal(calJson.slots[0]!.startAt, '2026-12-30T16:30:00.000Z');
});

test('GET /api/calendar returns empty slots when 48h window is fully blocked beyond 24 historical display rows (#83)', async (t) => {
  const fixedNowMs = Date.parse('2026-12-30T16:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: fixedNowMs });
  t.after(() => t.mock.timers.reset());

  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx);
  const env = makeEnv(spire);
  const ts = String(Math.floor(fixedNowMs / 1000));

  const historicalEvents = Array.from({ length: 25 }, (_, i) => {
    const day = String(i + 1).padStart(2, '0');
    return {
      eventUid: `ev-full-hist-${day}`,
      provider: 'google',
      title: `Historical ${day}`,
      startAt: `2026-01-${day}T15:00:00Z`,
      endAt: `2026-01-${day}T15:30:00Z`,
    };
  });
  const syncBody = JSON.stringify({
    accountId: 'gcal',
    address: 'owner@example.com',
    provider: 'google',
    events: [
      ...historicalEvents,
      {
        eventUid: 'ev-ooo-48h',
        provider: 'google',
        title: 'Out of Office',
        startAt: '2026-12-30T14:00:00Z',
        endAt: '2027-01-02T00:00:00Z',
      },
    ],
  });
  const syncRes = await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: {
        'x-assistwen-ts': ts,
        'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, syncBody),
      },
      body: syncBody,
    }),
    env,
  );
  assert.equal(syncRes.status, 200);

  const calRes = await worker.fetch(
    new Request('https://spire.example.com/api/calendar', {
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}` },
    }),
    env,
  );
  assert.equal(calRes.status, 200);
  const calJson = (await calRes.json()) as {
    events: Array<{ event_uid: string }>;
    slots: Array<{ startAt: string; endAt: string }>;
  };
  assert.equal(calJson.events.length, 24);
  assert.deepEqual(calJson.slots, []);
});

test('character-kit v1.9.0 OAuth metadata gate and escapeHtml preserve exact Worker contracts', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx);
  const env = makeEnv(spire);

  const prmRes = await worker.fetch(new Request('https://spire.example.com/.well-known/oauth-protected-resource'), env);
  assert.equal(prmRes.status, 200);
  assert.deepEqual(await prmRes.json(), {
    resource: 'https://spire.example.com/mcp',
    authorization_servers: ['https://spire.example.com'],
    scopes_supported: ['assistwen:read', 'assistwen:propose'],
    bearer_methods_supported: ['header'],
  });

  const asRes = await worker.fetch(new Request('https://spire.example.com/.well-known/oauth-authorization-server'), env);
  assert.equal(asRes.status, 200);
  assert.deepEqual(await asRes.json(), {
    issuer: 'https://spire.example.com',
    authorization_endpoint: 'https://spire.example.com/authorize',
    token_endpoint: 'https://spire.example.com/token',
    registration_endpoint: 'https://spire.example.com/register',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['assistwen:read', 'assistwen:propose'],
  });

  const reg = await worker.fetch(
    new Request('https://spire.example.com/register', {
      method: 'POST',
      body: JSON.stringify({
        redirect_uris: ['http://127.0.0.1:4555/callback'],
        client_name: `A&B <C> "D" 'E'`,
      }),
    }),
    env,
  );
  assert.equal(reg.status, 201);
  const { client_id: clientId } = (await reg.json()) as { client_id: string };
  const challenge = await computePkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
  const authHtml = await worker.fetch(
    new Request(
      `https://spire.example.com/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent('http://127.0.0.1:4555/callback')}&code_challenge=${challenge}&code_challenge_method=S256`,
    ),
    env,
  );
  assert.equal(authHtml.status, 200);
  const html = await authHtml.text();
  assert.ok(html.includes('A&amp;B &lt;C&gt; &quot;D&quot; &#39;E&#39;'));
});

test('GET /api/calendar omits cancelled events from display and slot blocking (#111)', async (t) => {
  const fixedNowMs = Date.parse('2026-12-30T16:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: fixedNowMs });
  t.after(() => t.mock.timers.reset());

  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx);
  const env = makeEnv(spire);
  const ts = String(Math.floor(fixedNowMs / 1000));

  const syncBody = JSON.stringify({
    accountId: 'gcal',
    address: 'owner@example.com',
    provider: 'google',
    events: [
      {
        eventUid: 'ev-active-1',
        provider: 'google',
        title: 'Active Sync',
        startAt: '2026-12-30T17:00:00Z',
        endAt: '2026-12-30T17:30:00Z',
        busyStatus: 'busy',
      },
      {
        eventUid: 'ev-cancelled-1',
        provider: 'google',
        title: 'Cancelled Sync',
        startAt: '2026-12-30T16:00:00Z',
        endAt: '2026-12-30T16:30:00Z',
        busyStatus: 'Cancelled',
      },
    ],
  });
  const syncRes = await worker.fetch(
    new Request('https://spire.example.com/link/sync', {
      method: 'POST',
      headers: {
        'x-assistwen-ts': ts,
        'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, syncBody),
      },
      body: syncBody,
    }),
    env,
  );
  assert.equal(syncRes.status, 200);

  const calRes = await worker.fetch(
    new Request('https://spire.example.com/api/calendar', {
      headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}` },
    }),
    env,
  );
  assert.equal(calRes.status, 200);
  const calJson = (await calRes.json()) as {
    events: Array<{ event_uid: string; busy_status: string }>;
    slots: Array<{ startAt: string; endAt: string }>;
  };
  assert.deepEqual(
    calJson.events.map((e) => e.event_uid),
    ['ev-active-1'],
  );
  assert.equal(calJson.slots.length, 3);
  assert.equal(calJson.slots[0]!.startAt, '2026-12-30T16:00:00.000Z');
});

test('/link/configure validates provider and GitHub Vault atomically without partial persistence (#80)', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx);
  const env = makeEnv(spire);
  const ts = String(Math.floor(Date.now() / 1000));
  const configure = async (payload: Record<string, unknown>) => {
    const body = JSON.stringify(payload);
    return worker.fetch(
      new Request('https://spire.example.com/link/configure', {
        method: 'POST',
        headers: {
          'x-assistwen-ts': ts,
          'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, body),
        },
        body,
      }),
      env,
    );
  };
  const readMeta = (key: string) => {
    const row = spire.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0];
    return row ? (JSON.parse(row.value) as Record<string, unknown>) : null;
  };

  assert.equal((await configure({ provider: 'google', clientId: 'cid-initial', maxMessages: 20 })).status, 200);
  const initialProvider = readMeta('provider_sync_config')!;
  spire.sql.run(
    "INSERT INTO meta (key, value) VALUES ('provider_sync_config', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    JSON.stringify({ ...initialProvider, historyId: 'hist-keep-1' }),
  );
  assert.equal((await configure({ githubVault: { repo: 'example-org/vault-repo', branch: 'main' } })).status, 200);

  // Valid provider + invalid Vault -> 400, provider maxMessages=20 and historyId preserved.
  const badVaultRes = await configure({
    maxMessages: 5,
    githubVault: { repo: 'not/a/valid/repo' },
  });
  assert.equal(badVaultRes.status, 400);
  const afterBadVault = readMeta('provider_sync_config')!;
  assert.equal(afterBadVault['maxMessages'], 20);
  assert.equal(afterBadVault['historyId'], 'hist-keep-1');
  assert.equal(readMeta('github_vault_config')?.['repo'], 'example-org/vault-repo');

  // Invalid provider + valid Vault -> 400, existing Vault repo preserved.
  const badProviderRes = await configure({
    maxMessages: Number.NaN,
    githubVault: { repo: 'example-org/should-not-write', branch: 'main' },
  });
  assert.equal(badProviderRes.status, 400);
  assert.equal(readMeta('github_vault_config')?.['repo'], 'example-org/vault-repo');
  assert.equal(readMeta('provider_sync_config')?.['maxMessages'], 20);
});

test('/link/configure invalidates accessTokenCache when clientId or tokenUrl changes for same provider (#113)', async () => {
  const tokenCalls: Array<{ url: string; clientId: string }> = [];
  let tokenSeq = 0;
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const u = new URL(url);
    if (u.pathname === '/token' || u.pathname === '/o/oauth2/token') {
      tokenSeq += 1;
      const params = new URLSearchParams(String(init?.body ?? ''));
      tokenCalls.push({ url, clientId: params.get('client_id') ?? '' });
      return new Response(
        JSON.stringify({ access_token: `tok-${tokenSeq}`, expires_in: 3600 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (u.hostname === 'gmail.googleapis.com' && u.pathname.endsWith('/profile')) {
      return new Response(JSON.stringify({ emailAddress: 'owner@example.com', historyId: '100' }));
    }
    if (u.hostname === 'gmail.googleapis.com' && u.pathname.endsWith('/messages')) {
      return new Response(JSON.stringify({ messages: [] }));
    }
    if (u.hostname === 'www.googleapis.com' && u.pathname.includes('/calendar/')) {
      return new Response(JSON.stringify({ items: [] }));
    }
    if (u.hostname === 'people.googleapis.com') {
      return new Response(JSON.stringify({ connections: [] }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx, { GOOGLE_REFRESH_TOKEN: 'ref-tok' }, undefined, mockFetch);
  const env = makeEnv(spire);
  const ts = String(Math.floor(Date.now() / 1000));
  const configure = async (payload: Record<string, unknown>) => {
    const body = JSON.stringify(payload);
    return worker.fetch(
      new Request('https://spire.example.com/link/configure', {
        method: 'POST',
        headers: {
          'x-assistwen-ts': ts,
          'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, body),
        },
        body,
      }),
      env,
    );
  };
  const syncNow = () =>
    worker.fetch(
      new Request('https://spire.example.com/api/sync-now', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}` },
      }),
      env,
    );

  assert.equal((await configure({ provider: 'google', clientId: 'cid-1' })).status, 200);
  assert.equal((await syncNow()).status, 200);
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0]?.clientId, 'cid-1');

  // Unchanged config reuses cached token.
  assert.equal((await syncNow()).status, 200);
  assert.equal(tokenCalls.length, 1);

  // Changing clientId invalidates cache and refreshes with cid-2.
  assert.equal((await configure({ provider: 'google', clientId: 'cid-2' })).status, 200);
  assert.equal((await syncNow()).status, 200);
  assert.equal(tokenCalls.length, 2);
  assert.equal(tokenCalls[1]?.clientId, 'cid-2');

  // Changing tokenUrl invalidates cache and refreshes against the new allowed endpoint.
  assert.equal(
    (await configure({ provider: 'google', tokenUrl: 'https://accounts.google.com/o/oauth2/token' })).status,
    200,
  );
  assert.equal((await syncNow()).status, 200);
  assert.equal(tokenCalls.length, 3);
  assert.equal(tokenCalls[2]?.url, 'https://accounts.google.com/o/oauth2/token');
});

test('in-flight Google and Microsoft syncs do not overwrite newer accepted /link/configure settings (#81)', async () => {
  const makeDeferred = () => {
    let release!: () => void;
    let markEntered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { markEntered = resolve; });
    return { gate, entered, release, markEntered };
  };

  // --- Google paused fetch vs accepted maxMessages update + resetCursors ---
  let pauseGoogle = true;
  const googlePause = makeDeferred();
  const googleFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    if (u.hostname === 'oauth2.googleapis.com') {
      return new Response(JSON.stringify({ access_token: 'g-tok', expires_in: 3600 }));
    }
    if (u.hostname === 'gmail.googleapis.com' && u.pathname.endsWith('/profile')) {
      if (pauseGoogle) {
        pauseGoogle = false;
        googlePause.markEntered();
        await googlePause.gate;
      }
      return new Response(JSON.stringify({ emailAddress: 'owner@example.com', historyId: 'stale-999' }));
    }
    if (u.hostname === 'gmail.googleapis.com' && u.pathname.endsWith('/messages')) {
      return new Response(JSON.stringify({ messages: [] }));
    }
    if (u.hostname === 'www.googleapis.com' && u.pathname.includes('/calendar/')) {
      return new Response(JSON.stringify({ items: [] }));
    }
    if (u.hostname === 'people.googleapis.com') {
      return new Response(JSON.stringify({ connections: [] }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const gCtx = createMemoryDurableContext();
  const gSpire = new AssistwenSpire(gCtx, { GOOGLE_REFRESH_TOKEN: 'g-ref' }, undefined, googleFetch);
  const gEnv = makeEnv(gSpire);
  const ts = String(Math.floor(Date.now() / 1000));
  const postCfg = async (env: ReturnType<typeof makeEnv>, payload: Record<string, unknown>) => {
    const body = JSON.stringify(payload);
    return worker.fetch(
      new Request('https://spire.example.com/link/configure', {
        method: 'POST',
        headers: {
          'x-assistwen-ts': ts,
          'x-assistwen-sig': await signLinkPayload(env.LINK_HMAC_SECRET, ts, body),
        },
        body,
      }),
      env,
    );
  };
  const readCfg = (spire: AssistwenSpire) =>
    JSON.parse(
      spire.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'provider_sync_config'")[0]!.value,
    ) as Record<string, unknown>;

  assert.equal((await postCfg(gEnv, { provider: 'google', clientId: 'cid-g', maxMessages: 20 })).status, 200);
  const inFlightGoogle = worker.fetch(
    new Request('https://spire.example.com/api/sync-now', {
      method: 'POST',
      headers: { authorization: `Bearer ${gEnv.MCP_BEARER_TOKEN}` },
    }),
    gEnv,
  );
  await googlePause.entered;
  assert.equal((await postCfg(gEnv, { maxMessages: 5, resetCursors: true })).status, 200);
  googlePause.release();
  assert.equal((await inFlightGoogle).status, 200);

  const afterRacedGoogle = readCfg(gSpire);
  assert.equal(afterRacedGoogle['maxMessages'], 5);
  assert.equal(afterRacedGoogle['historyId'], undefined);

  // Uncontended Google sync still advances historyId.
  const okGoogle = await worker.fetch(
    new Request('https://spire.example.com/api/sync-now', {
      method: 'POST',
      headers: { authorization: `Bearer ${gEnv.MCP_BEARER_TOKEN}` },
    }),
    gEnv,
  );
  assert.equal(okGoogle.status, 200);
  assert.equal(readCfg(gSpire)['historyId'], 'stale-999');

  // --- Microsoft paused fetch vs accepted maxMessages + provider switch ---
  let pauseMs = true;
  const msPause = makeDeferred();
  const msFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    if (u.hostname === 'login.microsoftonline.com') {
      return new Response(JSON.stringify({ access_token: 'ms-tok', expires_in: 3600 }));
    }
    if (u.hostname === 'graph.microsoft.com' && u.pathname.includes('/messages/delta')) {
      if (pauseMs) {
        pauseMs = false;
        msPause.markEntered();
        await msPause.gate;
      }
      return new Response(
        JSON.stringify({ value: [], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/delta?token=stale' }),
      );
    }
    if (u.hostname === 'graph.microsoft.com' && u.pathname.includes('/calendarView')) {
      return new Response(JSON.stringify({ value: [] }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const mCtx = createMemoryDurableContext();
  const mSpire = new AssistwenSpire(mCtx, { MICROSOFT_REFRESH_TOKEN: 'ms-ref' }, undefined, msFetch);
  const mEnv = makeEnv(mSpire);
  assert.equal((await postCfg(mEnv, { provider: 'microsoft', clientId: 'cid-ms', maxMessages: 20 })).status, 200);
  const inFlightMs = worker.fetch(
    new Request('https://spire.example.com/api/sync-now', {
      method: 'POST',
      headers: { authorization: `Bearer ${mEnv.MCP_BEARER_TOKEN}` },
    }),
    mEnv,
  );
  await msPause.entered;
  assert.equal((await postCfg(mEnv, { provider: 'google', maxMessages: 7, resetCursors: true })).status, 200);
  msPause.release();
  assert.equal((await inFlightMs).status, 200);

  const afterRacedMs = readCfg(mSpire);
  assert.equal(afterRacedMs['provider'], 'google');
  assert.equal(afterRacedMs['maxMessages'], 7);
  assert.equal(afterRacedMs['deltaLink'], undefined);
});

test('/api/session issues HttpOnly Strict cookie with CSRF protection, persists owner writes across reload, stays isolated from /mcp, and revokes cleanly (Order 2)', async () => {
  const ctx = createMemoryDurableContext();
  const spire = new AssistwenSpire(ctx);
  const env = makeEnv(spire);

  // Unauthenticated session check reports authenticated: false.
  const initSess = await worker.fetch(new Request('https://spire.example.com/api/session'), env);
  assert.equal(initSess.status, 200);
  assert.equal(initSess.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await initSess.json(), { authenticated: false });

  // Wrong owner token rejected (401) and cross-origin POST rejected (403).
  const badToken = await worker.fetch(
    new Request('https://spire.example.com/api/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://spire.example.com' },
      body: JSON.stringify({ ownerToken: 'wrong-token' }),
    }),
    env,
  );
  assert.equal(badToken.status, 401);

  const crossOrigin = await worker.fetch(
    new Request('https://spire.example.com/api/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example.org' },
      body: JSON.stringify({ ownerToken: env.MCP_BEARER_TOKEN }),
    }),
    env,
  );
  assert.equal(crossOrigin.status, 403);

  // Valid owner token exchange issues HttpOnly; Secure; SameSite=Strict cookie + CSRF token.
  const loginRes = await worker.fetch(
    new Request('https://spire.example.com/api/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://spire.example.com' },
      body: JSON.stringify({ ownerToken: env.MCP_BEARER_TOKEN }),
    }),
    env,
  );
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^assistwen_session=asts_[0-9a-f]{48};/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.match(setCookie, /Max-Age=28800/);
  const cookieHeader = setCookie.split(';')[0]!;
  const loginJson = (await loginRes.json()) as { authenticated: boolean; csrfToken: string };
  assert.equal(loginJson.authenticated, true);
  assert.ok(loginJson.csrfToken.length >= 32);

  // Reload check: GET /api/session and GET /api/spire work via cookie alone.
  const reloadSess = await worker.fetch(
    new Request('https://spire.example.com/api/session', { headers: { cookie: cookieHeader } }),
    env,
  );
  assert.equal(((await reloadSess.json()) as { authenticated: boolean }).authenticated, true);
  const readSpire = await worker.fetch(
    new Request('https://spire.example.com/api/spire', { headers: { cookie: cookieHeader } }),
    env,
  );
  assert.equal(readSpire.status, 200);

  // Mutating write without CSRF header fails closed (403).
  const noCsrf = await worker.fetch(
    new Request('https://spire.example.com/api/jokers', {
      method: 'POST',
      headers: { cookie: cookieHeader, 'content-type': 'application/json', origin: 'https://spire.example.com' },
      body: JSON.stringify({ jokers: ['vip_beacon'] }),
    }),
    env,
  );
  assert.equal(noCsrf.status, 403);

  // Mutating write with matching CSRF header and same origin succeeds and persists across reload.
  const saveJokers = await worker.fetch(
    new Request('https://spire.example.com/api/jokers', {
      method: 'POST',
      headers: {
        cookie: cookieHeader,
        'content-type': 'application/json',
        origin: 'https://spire.example.com',
        'x-assistwen-csrf': loginJson.csrfToken,
      },
      body: JSON.stringify({ jokers: ['vip_beacon', 'voice_mirror'] }),
    }),
    env,
  );
  assert.equal(saveJokers.status, 200);
  const personaAfter = await worker.fetch(
    new Request('https://spire.example.com/api/persona', { headers: { cookie: cookieHeader } }),
    env,
  );
  assert.deepEqual(
    ((await personaAfter.json()) as { persona: { activeJokers: string[] } }).persona.activeJokers,
    ['vip_beacon', 'voice_mirror'],
  );

  // HUD session cookie is never accepted on /mcp.
  const mcpWithCookie = await worker.fetch(
    new Request('https://spire.example.com/mcp', {
      method: 'POST',
      headers: { cookie: cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }),
    env,
  );
  assert.equal(mcpWithCookie.status, 401);

  // DELETE /api/session requires CSRF header, revokes server session, and expires cookie.
  const badLogout = await worker.fetch(
    new Request('https://spire.example.com/api/session', {
      method: 'DELETE',
      headers: { cookie: cookieHeader, origin: 'https://spire.example.com' },
    }),
    env,
  );
  assert.equal(badLogout.status, 403);

  const goodLogout = await worker.fetch(
    new Request('https://spire.example.com/api/session', {
      method: 'DELETE',
      headers: {
        cookie: cookieHeader,
        origin: 'https://spire.example.com',
        'x-assistwen-csrf': loginJson.csrfToken,
      },
    }),
    env,
  );
  assert.equal(goodLogout.status, 200);
  assert.match(goodLogout.headers.get('set-cookie') ?? '', /Max-Age=0/);

  const afterRevoke = await worker.fetch(
    new Request('https://spire.example.com/api/spire', { headers: { cookie: cookieHeader } }),
    env,
  );
  assert.equal(afterRevoke.status, 401);
});
