// SPDX-License-Identifier: Apache-2.0
// AssistwenSpire SQLite Durable Object with FTS5, OAuth 2.1 tokens, and WebSocket Hibernation API ($0 no-card tier).

import { durableSql, type DurableStorage, type Sql } from '../../src/store/sql.ts';
import { migrateSql } from '../../src/store/schema-statements.ts';
import {
  decideApproval,
  enqueueApproval,
  threadKeyFor,
  upsertCalendarEvent,
  upsertScrollManifest,
} from '../../src/store/messages.ts';
import { handleMcpRequest } from './mcp.ts';
import { suggestThreeSlots } from '../../src/calendar/chrono.ts';
import {
  registerDcrClient,
  verifyPkceCodeExchange,
  type AuthCodeRecord,
  type RegisteredClient,
} from './auth.ts';

const MAX_DCR_CLIENTS = 32;
const ALLOWED_DECISION_STATES = new Set(['sealed', 'recalled', 'released', 'cancelled']);
const ALLOWED_OAUTH_SCOPES = new Set(['assistwen:read', 'assistwen:propose']);
const DEFAULT_OAUTH_SCOPE = 'assistwen:read assistwen:propose';

function parseValidatedScope(rawScope: string | undefined): string | null {
  if (rawScope === undefined || rawScope.trim() === '') return DEFAULT_OAUTH_SCOPE;
  const parts = rawScope.trim().split(/\s+/);
  const seen = new Set<string>();
  for (const part of parts) {
    if (!ALLOWED_OAUTH_SCOPES.has(part)) return null;
    seen.add(part);
  }
  return Array.from(seen).join(' ');
}

function parseScopeSet(header: string | null): Set<string> {
  if (header === null || header.trim() === '') {
    return new Set(ALLOWED_OAUTH_SCOPES);
  }
  return new Set(header.trim().split(/\s+/).filter(Boolean));
}

export interface DurableContextLike {
  readonly storage: DurableStorage;
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> | T;
  acceptWebSocket?(ws: unknown): void;
  setWebSocketAutoResponse?(pair: unknown): void;
  getWebSockets?(): unknown[];
}

export interface WebSocketPairFactory {
  create(): [unknown, unknown];
  createUpgradeResponse?(client: unknown): Response;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' },
  });
}

function normalizeUtcIso(raw: string): string {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new Error('Invalid timestamp');
  return d.toISOString();
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderAuthorizeHtml(params: {
  readonly clientName: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: string;
  readonly state: string;
  readonly scope: string;
}): Response {
  const redirectOrigin = new URL(params.redirectUri).origin;
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Authorize Assistwen MCP Client</title>
</head>
<body>
  <main>
    <h1>Authorize Assistwen MCP Access</h1>
    <p>Client: <strong>${escapeHtml(params.clientName)}</strong></p>
    <p>Redirect URI: <code>${escapeHtml(params.redirectUri)}</code></p>
    <p>Requested Scope: <code>${escapeHtml(params.scope)}</code></p>
    <form method="POST" action="/authorize">
      <input type="hidden" name="client_id" value="${escapeHtml(params.clientId)}">
      <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirectUri)}">
      <input type="hidden" name="code_challenge" value="${escapeHtml(params.codeChallenge)}">
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(params.codeChallengeMethod)}">
      <input type="hidden" name="state" value="${escapeHtml(params.state)}">
      <input type="hidden" name="scope" value="${escapeHtml(params.scope)}">
      <label for="owner_token">Owner Token</label>
      <input id="owner_token" type="password" name="owner_token" required autocomplete="off">
      <button type="submit">Authorize</button>
    </form>
  </main>
</body>
</html>
`;
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': `default-src 'none'; form-action 'self' ${redirectOrigin}; frame-ancestors 'none'; base-uri 'none'`,
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    },
  });
}

export class AssistwenSpire {
  readonly sql: Sql;
  private readonly ctx: DurableContextLike;
  private readonly wsFactory?: WebSocketPairFactory;

  constructor(ctx: DurableContextLike, _env: unknown = {}, wsFactory?: WebSocketPairFactory) {
    this.ctx = ctx;
    this.wsFactory = wsFactory;
    this.sql = durableSql(ctx.storage);
    ctx.blockConcurrencyWhile(async () => {
      migrateSql(this.sql);
      this.sql.run(
        `INSERT INTO game_profile (id, clarity_xp, rank_key, streak_days, accuracy_shield, charms_json, culls_count, updated_at)
         VALUES (1, 0, 'dawnlight', 1, 1, '["dawn_shield"]', 0, ?)
         ON CONFLICT (id) DO NOTHING`,
        new Date().toISOString(),
      );
    });
    if (
      typeof ctx.setWebSocketAutoResponse === 'function' &&
      typeof (globalThis as Record<string, unknown>)['WebSocketRequestResponsePair'] === 'function'
    ) {
      const PairCtor = (globalThis as Record<string, unknown>)['WebSocketRequestResponsePair'] as new (
        req: string,
        res: string,
      ) => unknown;
      ctx.setWebSocketAutoResponse(new PairCtor('ping', 'pong'));
    }
  }

  /** Stores a dynamically registered OAuth 2.1 client capped at MAX_DCR_CLIENTS (FIFO eviction via rowid). */
  saveDcrClient(client: RegisteredClient): void {
    this.sql.transaction(() => {
      const existing = this.sql.all<{ key: string }>("SELECT key FROM meta WHERE key LIKE 'oauth_client:%' ORDER BY rowid ASC");
      while (existing.length >= MAX_DCR_CLIENTS) {
        const oldest = existing.shift();
        if (oldest) this.sql.run('DELETE FROM meta WHERE key = ?', oldest.key);
      }
      this.sql.run(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        `oauth_client:${client.clientId}`,
        JSON.stringify(client),
      );
    });
  }

  getDcrClient(clientId: string): RegisteredClient | null {
    const row = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', `oauth_client:${clientId}`)[0];
    return row ? (JSON.parse(row.value) as RegisteredClient) : null;
  }

  issueAuthCode(rec: AuthCodeRecord): void {
    this.sql.run(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      `oauth_code:${rec.code}`,
      JSON.stringify(rec),
    );
  }

  consumeAuthCode(code: string): AuthCodeRecord | null {
    const key = `oauth_code:${code}`;
    return this.sql.transaction(() => {
      const row = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0];
      if (!row) return null;
      this.sql.run('DELETE FROM meta WHERE key = ?', key);
      return JSON.parse(row.value) as AuthCodeRecord;
    });
  }

  issueAccessToken(scope: string, ttlSec = 3600): string {
    const rand = new Uint8Array(24);
    crypto.getRandomValues(rand);
    const token = 'ast_' + Array.from(rand, (b) => b.toString(16).padStart(2, '0')).join('');
    this.sql.run(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      `oauth_token:${token}`,
      JSON.stringify({ scope, expiresAtMs: Date.now() + ttlSec * 1000 }),
    );
    return token;
  }

  verifyAccessToken(token: string): { readonly valid: true; readonly scope: string } | { readonly valid: false } {
    const key = `oauth_token:${token}`;
    const row = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0];
    if (!row) return { valid: false };
    const parsed = JSON.parse(row.value) as { scope?: string; expiresAtMs?: number };
    if (!parsed.expiresAtMs || Date.now() > parsed.expiresAtMs) {
      this.sql.run('DELETE FROM meta WHERE key = ?', key);
      return { valid: false };
    }
    return { valid: true, scope: parsed.scope?.trim() || 'assistwen:read' };
  }

  private applySyncBatch(payload: Record<string, unknown>): {
    readonly syncedMessages: number;
    readonly syncedEvents: number;
    readonly syncedScrolls: number;
  } {
    const accountId = typeof payload['accountId'] === 'string' && payload['accountId'] ? payload['accountId'] : 'primary';
    const address = typeof payload['address'] === 'string' ? payload['address'] : 'owner@example.com';
    const provider = typeof payload['provider'] === 'string' ? payload['provider'] : 'google';

    let syncedMessages = 0;
    let syncedEvents = 0;
    let syncedScrolls = 0;

    this.sql.transaction(() => {
      this.sql.run(
        `INSERT INTO accounts (id, address, kind, last_sync_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET address = excluded.address, last_sync_at = excluded.last_sync_at`,
        accountId,
        address,
        provider,
        new Date().toISOString(),
      );

      if (Array.isArray(payload['messages'])) {
        for (const raw of payload['messages']) {
          if (!raw || typeof raw !== 'object') continue;
          const m = raw as Record<string, unknown>;
          const messageId = String(m['messageId'] ?? '');
          const subject = String(m['subject'] ?? '');
          if (!messageId) continue;
          const threadKey = threadKeyFor(
            typeof m['threadKey'] === 'string' && m['threadKey'].trim() ? m['threadKey'] : subject,
          );
          this.sql.run(
            `INSERT INTO messages (
              account_id, message_id, thread_key, from_addr, to_addrs, subject, date, folder,
              is_from_owner, body_text, attachment_names, sender_class
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (account_id, message_id, folder) DO UPDATE SET
              sender_class = COALESCE(excluded.sender_class, messages.sender_class),
              body_text = COALESCE(excluded.body_text, messages.body_text)`,
            accountId,
            messageId,
            threadKey,
            String(m['fromAddr'] ?? ''),
            JSON.stringify(Array.isArray(m['toAddrs']) ? m['toAddrs'] : []),
            subject,
            typeof m['date'] === 'string' ? normalizeUtcIso(m['date']) : new Date().toISOString(),
            String(m['folder'] ?? 'INBOX'),
            m['isFromOwner'] ? 1 : 0,
            typeof m['bodyText'] === 'string' ? m['bodyText'] : null,
            JSON.stringify(Array.isArray(m['attachmentNames']) ? m['attachmentNames'] : []),
            typeof m['senderClass'] === 'string' ? m['senderClass'] : null,
          );
          syncedMessages += 1;
        }
      }

      if (Array.isArray(payload['events'])) {
        for (const raw of payload['events']) {
          if (!raw || typeof raw !== 'object') continue;
          const ev = raw as Record<string, unknown>;
          if (!ev['eventUid'] || !ev['startAt'] || !ev['endAt']) continue;
          upsertCalendarEvent(this.sql, {
            accountId,
            provider: (ev['provider'] as 'google' | 'microsoft' | 'icloud') ?? 'google',
            eventUid: String(ev['eventUid']),
            title: String(ev['title'] ?? 'Busy'),
            startAt: normalizeUtcIso(String(ev['startAt'])),
            endAt: normalizeUtcIso(String(ev['endAt'])),
            tz: typeof ev['tz'] === 'string' ? ev['tz'] : 'UTC',
          });
          syncedEvents += 1;
        }
      }

      if (Array.isArray(payload['scrolls'])) {
        for (const raw of payload['scrolls']) {
          if (!raw || typeof raw !== 'object') continue;
          const sc = raw as Record<string, unknown>;
          if (!sc['fileId'] || !sc['name']) continue;
          upsertScrollManifest(this.sql, {
            accountId,
            provider: (sc['provider'] as 'google' | 'onedrive' | 'icloud' | 'local') ?? 'google',
            fileId: String(sc['fileId']),
            name: String(sc['name']),
            mimeType: String(sc['mimeType'] ?? 'application/octet-stream'),
            sizeBytes: typeof sc['sizeBytes'] === 'number' ? sc['sizeBytes'] : 0,
            modifiedAt: typeof sc['modifiedAt'] === 'string' ? normalizeUtcIso(sc['modifiedAt']) : new Date().toISOString(),
            sharedExternal: Boolean(sc['sharedExternal']),
          });
          syncedScrolls += 1;
        }
      }
    });

    return { syncedMessages, syncedEvents, syncedScrolls };
  }

  async fetch(request: Request): Promise<Response> {
    const u = new URL(request.url);
    const upgradeHeader = (request.headers.get('upgrade') ?? '').toLowerCase();

    if (upgradeHeader === 'websocket') {
      if (u.pathname !== '/link' && u.pathname !== '/link/ws') {
        return json({ error: 'WebSocket upgrades allowed only on authenticated /link' }, 403);
      }
      if (this.wsFactory && typeof this.ctx.acceptWebSocket === 'function') {
        const [client, server] = this.wsFactory.create();
        this.ctx.acceptWebSocket(server);
        if (this.wsFactory.createUpgradeResponse) {
          return this.wsFactory.createUpgradeResponse(client);
        }
        return new Response(null, { status: 101, webSocket: client } as ResponseInit);
      }
      if (typeof (globalThis as Record<string, unknown>)['WebSocketPair'] === 'function') {
        const PairCtor = (globalThis as Record<string, unknown>)['WebSocketPair'] as new () => [unknown, unknown];
        const pair = new PairCtor();
        this.ctx.acceptWebSocket?.(pair[1]);
        return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
      }
      return json({ error: 'WebSocketPair unavailable in test runtime' }, 501);
    }

    if (u.pathname === '/health') {
      return json({ ok: true, durableObject: 'AssistwenSpire', edge: 'cloudflare-free-workers' });
    }

    if (u.pathname === '/mcp') {
      const scopes = parseScopeSet(request.headers.get('x-assistwen-scope'));
      return handleMcpRequest(this.sql, request, scopes);
    }

    if (u.pathname === '/register' && request.method === 'POST') {
      try {
        const client = registerDcrClient(await request.json());
        this.saveDcrClient(client);
        return json({
          client_id: client.clientId,
          client_name: client.clientName,
          redirect_uris: client.redirectUris,
          token_endpoint_auth_method: 'none',
        }, 201);
      } catch {
        return json({ error: 'invalid_client_metadata', error_description: 'Invalid OAuth client registration metadata' }, 400);
      }
    }

    if (u.pathname === '/oauth/authorize' && request.method === 'GET') {
      const clientId = u.searchParams.get('client_id') ?? '';
      const redirectUri = u.searchParams.get('redirect_uri') ?? '';
      const codeChallenge = u.searchParams.get('code_challenge') ?? '';
      const codeChallengeMethod = u.searchParams.get('code_challenge_method') ?? 'S256';
      const responseType = u.searchParams.get('response_type');
      const state = u.searchParams.get('state') ?? '';
      const rawScope = u.searchParams.get('scope') ?? undefined;

      const registered = clientId ? this.getDcrClient(clientId) : null;
      if (
        !registered ||
        !redirectUri ||
        !registered.redirectUris.includes(redirectUri) ||
        !codeChallenge ||
        codeChallengeMethod !== 'S256' ||
        (responseType !== null && responseType !== 'code')
      ) {
        return json({ error: 'invalid_request' }, 400);
      }

      const scope = parseValidatedScope(rawScope);
      if (!scope) {
        return json({ error: 'invalid_scope' }, 400);
      }

      return renderAuthorizeHtml({
        clientName: registered.clientName,
        clientId: registered.clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod,
        state,
        scope,
      });
    }

    if (u.pathname === '/oauth/authorize' && request.method === 'POST') {
      const ct = (request.headers.get('content-type') ?? '').toLowerCase();
      const raw = await request.text();
      let clientId: string | undefined;
      let redirectUri: string | undefined;
      let codeChallenge: string | undefined;
      let codeChallengeMethod: string | undefined;
      let state: string | undefined;
      let scope: string | undefined;
      let isJsonBody = false;

      try {
        if (
          ct.includes('application/json') ||
          (!ct.includes('application/x-www-form-urlencoded') && raw.trimStart().startsWith('{'))
        ) {
          isJsonBody = true;
          const obj = JSON.parse(raw) as Record<string, unknown>;
          const str = (k1: string, k2?: string): string | undefined => {
            const v = obj[k1] ?? (k2 ? obj[k2] : undefined);
            return typeof v === 'string' ? v : undefined;
          };
          clientId = str('client_id', 'clientId');
          redirectUri = str('redirect_uri', 'redirectUri');
          codeChallenge = str('code_challenge', 'codeChallenge');
          codeChallengeMethod = str('code_challenge_method', 'codeChallengeMethod');
          state = str('state');
          scope = str('scope');
        } else {
          const params = new URLSearchParams(raw);
          clientId = params.get('client_id') ?? params.get('clientId') ?? undefined;
          redirectUri = params.get('redirect_uri') ?? params.get('redirectUri') ?? undefined;
          codeChallenge = params.get('code_challenge') ?? params.get('codeChallenge') ?? undefined;
          codeChallengeMethod = params.get('code_challenge_method') ?? params.get('codeChallengeMethod') ?? undefined;
          state = params.get('state') ?? undefined;
          scope = params.get('scope') ?? undefined;
        }
      } catch {
        return json({ error: 'invalid_request' }, 400);
      }

      const registered = clientId ? this.getDcrClient(clientId) : null;
      if (
        !registered ||
        !redirectUri ||
        !registered.redirectUris.includes(redirectUri) ||
        !codeChallenge ||
        (codeChallengeMethod && codeChallengeMethod !== 'S256')
      ) {
        return json({ error: 'invalid_request' }, 400);
      }
      const validatedScope = parseValidatedScope(scope);
      if (!validatedScope) {
        return json({ error: 'invalid_scope' }, 400);
      }
      const rand = new Uint8Array(18);
      crypto.getRandomValues(rand);
      const code = 'asto_' + Array.from(rand, (b) => b.toString(16).padStart(2, '0')).join('');
      this.issueAuthCode({
        code,
        clientId: registered.clientId,
        redirectUri,
        codeChallenge,
        scope: validatedScope,
        expiresAtMs: Date.now() + 300_000,
      });
      const redirect = new URL(redirectUri);
      redirect.searchParams.set('code', code);
      if (state) redirect.searchParams.set('state', state);

      const accept = (request.headers.get('accept') ?? '').toLowerCase();
      if (isJsonBody && accept.includes('application/json')) {
        return json({ ok: true, code, redirectUrl: redirect.toString() }, 200);
      }
      return new Response(null, {
        status: 302,
        headers: {
          location: redirect.toString(),
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    if (u.pathname === '/oauth/token' && request.method === 'POST') {
      const ct = (request.headers.get('content-type') ?? '').toLowerCase();
      const raw = await request.text();
      let grantType: string | undefined;
      let code: string | undefined;
      let clientId: string | undefined;
      let redirectUri: string | undefined;
      let codeVerifier: string | undefined;

      try {
        if (ct.includes('application/json') || raw.trimStart().startsWith('{')) {
          const obj = JSON.parse(raw) as Record<string, unknown>;
          grantType = typeof obj['grant_type'] === 'string' ? obj['grant_type'] : undefined;
          code = typeof obj['code'] === 'string' ? obj['code'] : undefined;
          clientId = typeof obj['client_id'] === 'string' ? obj['client_id'] : undefined;
          redirectUri = typeof obj['redirect_uri'] === 'string' ? obj['redirect_uri'] : undefined;
          codeVerifier = typeof obj['code_verifier'] === 'string' ? obj['code_verifier'] : undefined;
        } else {
          const params = new URLSearchParams(raw);
          grantType = params.get('grant_type') ?? undefined;
          code = params.get('code') ?? undefined;
          clientId = params.get('client_id') ?? undefined;
          redirectUri = params.get('redirect_uri') ?? undefined;
          codeVerifier = params.get('code_verifier') ?? undefined;
        }
      } catch {
        return json({ error: 'invalid_request' }, 400);
      }

      if (grantType !== 'authorization_code' || !code || !clientId || !redirectUri || !codeVerifier) {
        return json({ error: 'invalid_request' }, 400);
      }
      const record = this.consumeAuthCode(code);
      if (!record) return json({ error: 'invalid_grant' }, 400);
      const valid = await verifyPkceCodeExchange(record, {
        clientId,
        redirectUri,
        codeVerifier,
      });
      if (!valid) return json({ error: 'invalid_grant' }, 400);
      const accessToken = this.issueAccessToken(record.scope);
      return json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 3600,
        scope: record.scope,
      });
    }

    if (u.pathname === '/internal/oauth/verify' && request.method === 'POST') {
      const { token } = (await request.json()) as { token?: string };
      if (typeof token !== 'string') return json({ valid: false });
      const result = this.verifyAccessToken(token);
      return json(result.valid ? { valid: true, scope: result.scope } : { valid: false });
    }

    if (u.pathname === '/link/sync' && request.method === 'POST') {
      const payload = (await request.json()) as Record<string, unknown>;
      return json({ ok: true, ...this.applySyncBatch(payload) });
    }

    if (u.pathname === '/link/publish' && request.method === 'POST') {
      const item = (await request.json()) as {
        id: string;
        kind: 'reply' | 'calendar' | 'unsubscribe' | 'scroll';
        title: string;
        payloadText: string;
        digestSha256: string;
      };
      enqueueApproval(this.sql, item);
      return json({ ok: true, id: item.id, state: 'pending' });
    }

    if (u.pathname === '/link/decide' && request.method === 'POST') {
      const body = (await request.json()) as {
        id?: string;
        digestSha256?: string;
        state?: string;
      };
      if (
        typeof body.id !== 'string' ||
        typeof body.digestSha256 !== 'string' ||
        typeof body.state !== 'string' ||
        !ALLOWED_DECISION_STATES.has(body.state)
      ) {
        return json({ ok: false, error: 'Invalid decision payload or state' }, 400);
      }
      const typedState = body.state as 'sealed' | 'recalled' | 'released' | 'cancelled';
      const ok = decideApproval(this.sql, body.id, body.digestSha256, typedState);
      return json({ ok, id: body.id, state: typedState }, ok ? 200 : 409);
    }

    if (u.pathname.startsWith('/api/') && request.method === 'GET') {
      const scopes = parseScopeSet(request.headers.get('x-assistwen-scope'));
      if (!scopes.has('assistwen:read')) {
        return json({ error: 'insufficient_scope' }, 403);
      }
    }

    if (u.pathname === '/api/spire' && request.method === 'GET') {
      const prof = this.sql.all('SELECT clarity_xp, rank_key, streak_days, accuracy_shield, culls_count FROM game_profile WHERE id = 1')[0];
      return json(prof ?? {});
    }

    if (u.pathname === '/api/hand' && request.method === 'GET') {
      const cards = this.sql.all(
        "SELECT id, message_id, thread_key, from_addr, subject, date, sender_class, body_text FROM messages WHERE is_from_owner = 0 AND folder NOT IN ('Archive', 'Records') ORDER BY date DESC LIMIT 5",
      );
      return json({ hand: cards });
    }

    if (u.pathname === '/api/calendar' && request.method === 'GET') {
      const events = this.sql.all<{
        event_uid: string;
        title: string;
        start_at: string;
        end_at: string;
        busy_status: string;
      }>(
        'SELECT event_uid, title, start_at, end_at, busy_status FROM calendar_events ORDER BY start_at ASC LIMIT 24',
      );
      const startMs = Date.now();
      const winStart = new Date(startMs).toISOString();
      const winEnd = new Date(startMs + 48 * 3_600_000).toISOString();
      const busy = events.map((e) => ({ startAt: e.start_at, endAt: e.end_at, busyStatus: e.busy_status }));
      const slots = suggestThreeSlots(busy, winStart, winEnd, 30);
      return json({ events, slots });
    }

    if (u.pathname === '/api/scrolls' && request.method === 'GET') {
      const scrolls = this.sql.all(
        'SELECT file_id, provider, name, shared_external, modified_at FROM scroll_manifests ORDER BY modified_at DESC LIMIT 20',
      );
      return json({ scrolls });
    }

    if (u.pathname === '/api/approvals' && request.method === 'GET') {
      const queue = this.sql.all(
        'SELECT id, kind, title, digest_sha256, state, created_at FROM approval_queue ORDER BY created_at DESC LIMIT 20',
      );
      return json({ queue });
    }

    if (u.pathname === '/api/triage' && request.method === 'POST') {
      const scopes = parseScopeSet(request.headers.get('x-assistwen-scope'));
      if (!scopes.has('assistwen:propose')) {
        return json({ error: 'insufficient_scope' }, 403);
      }
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return json({ error: 'invalid_proposal' }, 400);
      }
      const b = body as Record<string, unknown>;
      const allowedKinds = new Set(['reply', 'calendar', 'unsubscribe', 'scroll']);
      if (
        typeof b['kind'] !== 'string' ||
        !allowedKinds.has(b['kind']) ||
        typeof b['title'] !== 'string' ||
        !b['title'].trim() ||
        typeof b['payloadText'] !== 'string' ||
        !b['payloadText'].trim()
      ) {
        return json({ error: 'invalid_proposal' }, 400);
      }
      const id = `hud_${crypto.randomUUID()}`;
      const payloadText = b['payloadText'];
      const title = b['title'].trim().slice(0, 180);
      const kind = b['kind'] as 'reply' | 'calendar' | 'unsubscribe' | 'scroll';
      const raw = new TextEncoder().encode(payloadText);
      const buf = await crypto.subtle.digest('SHA-256', raw);
      const digestSha256 = Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('');
      enqueueApproval(this.sql, { id, kind, title, payloadText, digestSha256 });
      return json({ ok: true, id, state: 'pending', digestSha256 });
    }

    return json({ error: 'Not found' }, 404);
  }
}
