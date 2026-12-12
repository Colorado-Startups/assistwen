// SPDX-License-Identifier: Apache-2.0
// AssistwenSpire SQLite Durable Object with FTS5, OAuth 2.1 tokens, and WebSocket Hibernation API ($0 no-card tier).

import { durableSql, type DurableStorage, type Sql } from '../../src/store/sql.ts';
import { migrateSql } from '../../src/store/schema-statements.ts';
import {
  decideApproval,
  enqueueApproval,
  getPersonaProfile,
  listVipContacts,
  threadKeyFor,
  upsertCalendarEvent,
  upsertContact,
  upsertPersonaProfile,
  upsertScrollManifest,
} from '../../src/store/messages.ts';
import { handleMcpRequest } from './mcp.ts';
import { suggestThreeSlots } from '../../src/calendar/chrono.ts';
import { assertAllowedOrigin, refreshAccessToken } from '../../src/providers/pkce.ts';
import {
  GOOGLE_ALLOWED_HOSTS,
  fetchGoogleProfile,
  getGmailMessage,
  listGmailHistory,
  listGmailRecentMessages,
  listGoogleCalendarEvents,
  listGoogleContacts,
} from '../../src/providers/google.ts';
import {
  MS_ALLOWED_HOSTS,
  fetchGraphCalendarView,
  fetchGraphInboxDelta,
} from '../../src/providers/microsoft.ts';
import { addressOf, domainOf, orgDomain } from '../../src/classify/headers.ts';
import { classifySender } from '../../src/classify/sender.ts';
import { MAX_ACTIVE_JOKERS, MIRROR_CHARMS, computeDeckPurity } from '../../src/game/assistwen-model.ts';
import {
  registerDcrClient,
  verifyPkceCodeExchange,
  type AuthCodeRecord,
  type RegisteredClient,
} from './auth.ts';

const MAX_DCR_CLIENTS = 32;
const MAX_BODY_CHARS = 16_384;
const COMPACT_AGE_DAYS = 90;
const EDGE_SYNC_MAX_MESSAGES = 20;
const GITHUB_VAULT_ALLOWED_HOSTS = ['raw.githubusercontent.com', 'api.github.com'] as const;
const VALID_JOKER_IDS = new Set<string>(MIRROR_CHARMS.map((c) => c.id));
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

export interface WorkerEnvSecrets {
  readonly GOOGLE_CLIENT_SECRET?: string;
  readonly GOOGLE_REFRESH_TOKEN?: string;
  readonly MICROSOFT_CLIENT_SECRET?: string;
  readonly MICROSOFT_REFRESH_TOKEN?: string;
  readonly GITHUB_VAULT_TOKEN?: string;
  readonly fetchFn?: typeof fetch;
}

interface ProviderSyncConfig {
  provider?: 'google' | 'microsoft';
  accountId?: string;
  address?: string;
  clientId?: string;
  tokenUrl?: string;
  historyId?: string;
  deltaLink?: string;
  pendingMessageIds?: string[];
  maxMessages?: number;
}

interface GitHubVaultConfig {
  repo?: string;
  branch?: string;
  styleUrl?: string;
  initiativesUrl?: string;
}

const GITHUB_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const GITHUB_BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const SECRET_CONFIG_KEYS = new Set([
  'clientSecret',
  'refreshToken',
  'githubToken',
  'token',
  'accessToken',
]);

function validateGitHubRepo(repo: string): string {
  const clean = repo.trim();
  if (!GITHUB_REPO_RE.test(clean) || clean.includes('..')) {
    throw new Error('Invalid GitHub repo format');
  }
  return clean;
}

function validateGitHubBranch(branch: string): string {
  const clean = branch.trim();
  if (
    !clean ||
    !GITHUB_BRANCH_RE.test(clean) ||
    clean.includes('..') ||
    clean.startsWith('/') ||
    clean.endsWith('/') ||
    clean.includes('//')
  ) {
    throw new Error('Invalid GitHub branch format');
  }
  return clean;
}

function parseStrictIsoDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || !parsed.toISOString().startsWith(trimmed)) {
    return null;
  }
  return trimmed;
}

export class AssistwenSpire {
  readonly sql: Sql;
  private readonly ctx: DurableContextLike;
  private readonly env: WorkerEnvSecrets;
  private readonly wsFactory?: WebSocketPairFactory;
  private readonly fetchFn: typeof fetch;
  private accessTokenCache: { provider: string; token: string; expiresAtMs: number } | null = null;

  constructor(
    ctx: DurableContextLike,
    env: unknown = {},
    wsFactory?: WebSocketPairFactory,
    fetchFn?: typeof fetch,
  ) {
    this.ctx = ctx;
    this.env = env && typeof env === 'object' ? (env as WorkerEnvSecrets) : {};
    this.wsFactory = wsFactory;
    this.fetchFn = fetchFn ?? this.env.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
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

  private readMetaJson<T>(key: string): T | null {
    const row = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0];
    if (!row) return null;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return null;
    }
  }

  private writeMetaJson(key: string, value: unknown): void {
    this.sql.run(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      key,
      JSON.stringify(value),
    );
  }

  private compactOldMessages(nowMs = Date.now()): void {
    const cutoffIso = new Date(nowMs - COMPACT_AGE_DAYS * 86_400_000).toISOString();
    this.sql.run(
      'UPDATE messages SET body_text = substr(body_text, 1, 500) WHERE date < ? AND length(body_text) > 500',
      cutoffIso,
    );
  }

  private applySyncBatch(payload: Record<string, unknown>): {
    readonly syncedMessages: number;
    readonly syncedEvents: number;
    readonly syncedScrolls: number;
    readonly syncedContacts: number;
  } {
    const accountId = typeof payload['accountId'] === 'string' && payload['accountId'] ? payload['accountId'] : 'primary';
    const address = typeof payload['address'] === 'string' ? payload['address'] : 'owner@example.com';
    const provider = typeof payload['provider'] === 'string' ? payload['provider'] : 'google';

    let syncedMessages = 0;
    let syncedEvents = 0;
    let syncedScrolls = 0;
    let syncedContacts = 0;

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
          const rawBody = typeof m['bodyText'] === 'string' ? m['bodyText'] : null;
          const bodyText = rawBody !== null && rawBody.length > MAX_BODY_CHARS
            ? rawBody.slice(0, MAX_BODY_CHARS)
            : rawBody;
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
            bodyText,
            JSON.stringify(Array.isArray(m['attachmentNames']) ? m['attachmentNames'] : []),
            typeof m['senderClass'] === 'string' ? m['senderClass'] : null,
          );
          syncedMessages += 1;
        }
      }

      if (Array.isArray(payload['removedMessageIds'])) {
        for (const rawId of payload['removedMessageIds']) {
          if (typeof rawId !== 'string' || !rawId.trim()) continue;
          this.sql.run(
            "UPDATE messages SET folder = 'Archive' WHERE account_id = ? AND message_id = ?",
            accountId,
            rawId.trim(),
          );
        }
      }

      const seenEventUids = new Set<string>();
      if (Array.isArray(payload['events'])) {
        for (const raw of payload['events']) {
          if (!raw || typeof raw !== 'object') continue;
          const ev = raw as Record<string, unknown>;
          if (!ev['eventUid'] || !ev['startAt'] || !ev['endAt']) continue;
          const eventUid = String(ev['eventUid']);
          seenEventUids.add(eventUid);
          upsertCalendarEvent(this.sql, {
            accountId,
            provider: (ev['provider'] as 'google' | 'microsoft' | 'icloud') ?? 'google',
            eventUid,
            title: String(ev['title'] ?? 'Busy'),
            startAt: normalizeUtcIso(String(ev['startAt'])),
            endAt: normalizeUtcIso(String(ev['endAt'])),
            tz: typeof ev['tz'] === 'string' ? ev['tz'] : 'UTC',
            ...(typeof ev['busyStatus'] === 'string' ? { busyStatus: ev['busyStatus'] } : {}),
          });
          syncedEvents += 1;
        }
      }

      const calWin = payload['calendarSyncWindow'];
      if (calWin && typeof calWin === 'object' && !Array.isArray(calWin)) {
        const w = calWin as Record<string, unknown>;
        if (typeof w['startAt'] === 'string' && typeof w['endAt'] === 'string') {
          const winProvider = typeof w['provider'] === 'string' ? w['provider'] : provider;
          const winStart = normalizeUtcIso(w['startAt']);
          const winEnd = normalizeUtcIso(w['endAt']);
          const existingEvents = this.sql.all<{ event_uid: string }>(
            `SELECT event_uid FROM calendar_events
             WHERE account_id = ? AND provider = ? AND end_at > ? AND start_at < ? AND busy_status != 'cancelled'`,
            accountId,
            winProvider,
            winStart,
            winEnd,
          );
          const nowStamp = new Date().toISOString();
          for (const row of existingEvents) {
            if (!seenEventUids.has(row.event_uid)) {
              this.sql.run(
                `UPDATE calendar_events SET busy_status = 'cancelled', updated_at = ?
                 WHERE account_id = ? AND provider = ? AND event_uid = ?`,
                nowStamp,
                accountId,
                winProvider,
                row.event_uid,
              );
            }
          }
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

      if (Array.isArray(payload['contacts'])) {
        for (const raw of payload['contacts']) {
          if (!raw || typeof raw !== 'object') continue;
          const c = raw as Record<string, unknown>;
          const email = typeof c['email'] === 'string' ? c['email'].trim().toLowerCase() : '';
          if (!email || !email.includes('@')) continue;
          const explicitDomain = typeof c['orgDomain'] === 'string' ? c['orgDomain'].trim().toLowerCase() : '';
          upsertContact(this.sql, {
            email,
            name: typeof c['name'] === 'string' ? c['name'] : null,
            orgDomain: explicitDomain || orgDomain(domainOf(email)),
            vipTier: typeof c['vipTier'] === 'number' ? c['vipTier'] : 1,
            ...(typeof c['responseSlaHours'] === 'number' ? { responseSlaHours: c['responseSlaHours'] } : {}),
            ...(typeof c['threadCount'] === 'number' ? { threadCount: c['threadCount'] } : {}),
            ...(typeof c['lastContactAt'] === 'string' ? { lastContactAt: c['lastContactAt'] } : {}),
            provider: typeof c['provider'] === 'string' ? c['provider'] : provider,
            ...(typeof c['notes'] === 'string' ? { notes: c['notes'] } : {}),
          });
          syncedContacts += 1;
        }
      }

      this.compactOldMessages();
    });

    return { syncedMessages, syncedEvents, syncedScrolls, syncedContacts };
  }

  private async fetchVaultFile(url: string, token?: string): Promise<{ readonly status: number; readonly text: string | null }> {
    assertAllowedOrigin(url, GITHUB_VAULT_ALLOWED_HOSTS);
    const headers: Record<string, string> = { 'user-agent': 'assistwen-spire' };
    if (token?.trim()) {
      headers['authorization'] = `Bearer ${token.trim()}`;
    }
    const res = await this.fetchFn(url, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return { status: 404, text: null };
    if (!res.ok) throw new Error(`GitHub Vault fetch failed (HTTP ${res.status})`);
    return { status: res.status, text: await res.text() };
  }

  private async syncGitHubVaultPersona(): Promise<boolean> {
    const cfg = this.readMetaJson<GitHubVaultConfig>('github_vault_config');
    if (!cfg) return false;
    const branch = cfg.branch?.trim() ? validateGitHubBranch(cfg.branch) : 'main';
    const cleanRepo = cfg.repo?.trim() ? validateGitHubRepo(cfg.repo) : '';
    const encodedBranch = branch.split('/').map((part) => encodeURIComponent(part)).join('/');
    const styleUrl = cfg.styleUrl?.trim()
      || (cleanRepo ? `https://raw.githubusercontent.com/${cleanRepo}/${encodedBranch}/STYLE.md` : '');
    const fallbackStyleUrl = !cfg.styleUrl?.trim() && cleanRepo
      ? `https://raw.githubusercontent.com/${cleanRepo}/${encodedBranch}/style.md`
      : '';
    const initiativesUrl = cfg.initiativesUrl?.trim()
      || (cleanRepo ? `https://raw.githubusercontent.com/${cleanRepo}/${encodedBranch}/initiatives.md` : '');

    if (!styleUrl && !initiativesUrl) return false;

    const vaultToken = this.env.GITHUB_VAULT_TOKEN?.trim() || undefined;
    let styleMd: string | undefined;
    let initiativesMd: string | undefined;

    if (styleUrl) {
      const first = await this.fetchVaultFile(styleUrl, vaultToken);
      if (first.text !== null) {
        styleMd = first.text;
      } else if (fallbackStyleUrl) {
        const second = await this.fetchVaultFile(fallbackStyleUrl, vaultToken);
        if (second.text !== null) styleMd = second.text;
      }
    }
    if (initiativesUrl) {
      const initRes = await this.fetchVaultFile(initiativesUrl, vaultToken);
      if (initRes.text !== null) initiativesMd = initRes.text;
    }

    if (styleMd === undefined && initiativesMd === undefined) return false;
    upsertPersonaProfile(this.sql, {
      ...(styleMd !== undefined ? { styleMd } : {}),
      ...(initiativesMd !== undefined ? { initiativesMd } : {}),
    });
    return true;
  }

  private async runEdgeSync(): Promise<Record<string, unknown>> {
    this.compactOldMessages();
    const personaSynced = await this.syncGitHubVaultPersona();
    const cfg = this.readMetaJson<ProviderSyncConfig>('provider_sync_config');
    if (!cfg) {
      return {
        ok: true,
        syncedMessages: 0,
        skipped: 'no-provider-token',
        ...(personaSynced ? { personaSynced: true } : {}),
      };
    }

    const provider = cfg.provider === 'microsoft' ? 'microsoft' : 'google';
    const refreshToken = (
      provider === 'microsoft' ? this.env.MICROSOFT_REFRESH_TOKEN : this.env.GOOGLE_REFRESH_TOKEN
    )?.trim() ?? '';
    const clientSecret = (
      provider === 'microsoft' ? this.env.MICROSOFT_CLIENT_SECRET : this.env.GOOGLE_CLIENT_SECRET
    )?.trim() || undefined;

    const cachedValid =
      this.accessTokenCache !== null &&
      this.accessTokenCache.provider === provider &&
      Date.now() < this.accessTokenCache.expiresAtMs - 60_000;

    let bearer = cachedValid ? this.accessTokenCache!.token : '';
    if (!bearer && refreshToken && cfg.clientId?.trim()) {
      const refreshed = await refreshAccessToken(this.fetchFn, {
        tokenUrl:
          cfg.tokenUrl?.trim() ||
          (provider === 'microsoft'
            ? 'https://login.microsoftonline.com/common/oauth2/v2.0/token'
            : 'https://oauth2.googleapis.com/token'),
        allowedHosts: provider === 'microsoft' ? MS_ALLOWED_HOSTS : GOOGLE_ALLOWED_HOSTS,
        clientId: cfg.clientId.trim(),
        ...(clientSecret ? { clientSecret } : {}),
        refreshToken,
      });
      bearer = refreshed.accessToken;
      this.accessTokenCache = {
        provider,
        token: refreshed.accessToken,
        expiresAtMs: Date.now() + refreshed.expiresIn * 1000,
      };
    }

    if (!bearer) {
      return {
        ok: true,
        syncedMessages: 0,
        skipped: 'no-provider-token',
        ...(personaSynced ? { personaSynced: true } : {}),
      };
    }

    const maxMessages = Math.min(EDGE_SYNC_MAX_MESSAGES, Math.max(1, Math.trunc(cfg.maxMessages ?? EDGE_SYNC_MAX_MESSAGES)));
    const accountId = cfg.accountId?.trim() || 'primary';
    let address = cfg.address?.trim().toLowerCase() || 'owner@example.com';
    const nowIso = new Date().toISOString();
    const weekAheadIso = new Date(Date.now() + 7 * 86_400_000).toISOString();

    if (provider === 'microsoft') {
      const delta = await fetchGraphInboxDelta(this.fetchFn, bearer, cfg.deltaLink, maxMessages);
      const removedMessageIds = delta.messages.filter((m) => m.removed && m.id).map((m) => m.id);
      const messages = delta.messages
        .filter((m) => !m.removed)
        .map((m) => ({
          messageId: m.id,
          threadKey: m.conversationId || m.subject,
          fromAddr: m.fromAddr,
          toAddrs: m.toAddrs,
          subject: m.subject,
          date: m.receivedDateTime,
          folder: 'INBOX',
          isFromOwner: address ? m.fromAddr.toLowerCase() === address : false,
          bodyText: m.bodyPreview,
        }));
      let events: Array<Record<string, unknown>> = [];
      let calendarSynced = false;
      try {
        const cal = await fetchGraphCalendarView(this.fetchFn, bearer, nowIso, weekAheadIso);
        calendarSynced = cal.length <= 20;
        events = cal.slice(0, 20).map((ev) => ({
          eventUid: ev.uid,
          provider: 'microsoft',
          title: ev.subject,
          startAt: ev.startAt,
          endAt: ev.endAt,
          tz: ev.tz,
          busyStatus: ev.busyStatus,
        }));
      } catch (err) {
        if (!/HTTP (403|404)/.test((err as Error).message)) throw err;
      }
      const batch = this.applySyncBatch({
        accountId,
        address,
        provider: 'microsoft',
        messages,
        removedMessageIds,
        events,
        ...(calendarSynced ? { calendarSyncWindow: { provider: 'microsoft', startAt: nowIso, endAt: weekAheadIso } } : {}),
      });
      if (delta.deltaLink) {
        cfg.deltaLink = delta.deltaLink;
        this.writeMetaJson('provider_sync_config', cfg);
      }
      return { ok: true, provider, ...batch, ...(personaSynced ? { personaSynced: true } : {}) };
    }

    const queuedIds = Array.isArray(cfg.pendingMessageIds)
      ? cfg.pendingMessageIds.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))
      : [];
    let nextHistoryId = cfg.historyId?.trim() || undefined;
    let nextPendingIds = [...queuedIds];
    let rawMessages: Awaited<ReturnType<typeof listGmailRecentMessages>> = [];

    if (queuedIds.length > 0) {
      const batchIds = queuedIds.slice(0, maxMessages);
      nextPendingIds = queuedIds.slice(maxMessages);
      for (const id of batchIds) {
        try {
          rawMessages.push(await getGmailMessage(this.fetchFn, bearer, id));
        } catch (err) {
          if (!/HTTP 404/.test((err as Error).message)) throw err;
        }
      }
    } else if (nextHistoryId) {
      try {
        const hist = await listGmailHistory(this.fetchFn, bearer, nextHistoryId);
        const batchIds = hist.messageIds.slice(0, maxMessages);
        nextPendingIds = hist.messageIds.slice(maxMessages);
        for (const id of batchIds) {
          try {
            rawMessages.push(await getGmailMessage(this.fetchFn, bearer, id));
          } catch (err) {
            if (!/HTTP 404/.test((err as Error).message)) throw err;
          }
        }
        nextHistoryId = hist.nextHistoryId;
      } catch (err) {
        if (!/HTTP 404/.test((err as Error).message)) throw err;
        rawMessages = await listGmailRecentMessages(this.fetchFn, bearer, maxMessages);
        nextPendingIds = [];
        nextHistoryId = undefined;
        try {
          const profile = await fetchGoogleProfile(this.fetchFn, bearer);
          if (!cfg.address && profile.emailAddress) address = profile.emailAddress;
          if (profile.historyId) nextHistoryId = profile.historyId;
        } catch (profileErr) {
          if (!/HTTP (403|404)/.test((profileErr as Error).message)) throw profileErr;
        }
      }
    } else {
      rawMessages = await listGmailRecentMessages(this.fetchFn, bearer, maxMessages);
      try {
        const profile = await fetchGoogleProfile(this.fetchFn, bearer);
        if (!cfg.address && profile.emailAddress) address = profile.emailAddress;
        if (profile.historyId) nextHistoryId = profile.historyId;
      } catch (err) {
        if (!/HTTP (403|404)/.test((err as Error).message)) throw err;
      }
    }

    const ownerAddrs = address ? [address] : [];
    const messages = rawMessages.slice(0, maxMessages).map((m) => {
      const cleanFrom = addressOf(m.fromAddr);
      const isFromOwner = ownerAddrs.includes(cleanFrom);
      const headersMap: Record<string, string> = {
        to: m.toAddrs.join(', '),
        ...(m.listUnsubscribe ? { 'list-unsubscribe': m.listUnsubscribe } : {}),
        ...(m.listUnsubscribePost ? { 'list-unsubscribe-post': m.listUnsubscribePost } : {}),
        ...(m.listId ? { 'list-id': m.listId } : {}),
      };
      const senderClass = classifySender({
        headers: headersMap,
        subject: m.subject,
        fromAddr: cleanFrom,
        ownAddresses: ownerAddrs,
      });
      return {
        messageId: m.id,
        threadKey: m.subject || m.threadId,
        fromAddr: cleanFrom || m.fromAddr,
        toAddrs: m.toAddrs,
        subject: m.subject,
        date: m.date,
        folder: 'INBOX',
        isFromOwner,
        bodyText: m.bodyText,
        attachmentNames: m.attachmentNames,
        senderClass,
      };
    });

    let events: Array<Record<string, unknown>> = [];
    let calendarSynced = false;
    try {
      const calEvents = await listGoogleCalendarEvents(this.fetchFn, bearer, nowIso, weekAheadIso, { maxResults: 20 });
      calendarSynced = calEvents.length < 20;
      events = calEvents.map((ev) => ({
        eventUid: ev.eventUid,
        provider: 'google',
        title: ev.title,
        startAt: ev.startAt,
        endAt: ev.endAt,
        tz: ev.tz,
        busyStatus: ev.busyStatus,
      }));
    } catch (err) {
      if (!/HTTP (403|404)/.test((err as Error).message)) throw err;
    }

    let contacts: Array<Record<string, unknown>> = [];
    try {
      const googleContacts = await listGoogleContacts(this.fetchFn, bearer, 20);
      contacts = googleContacts.map((c) => ({
        email: c.email,
        name: c.name,
        orgDomain: c.orgDomain,
        vipTier: c.vipTier,
        provider: 'google',
        ...(c.notes ? { notes: c.notes } : {}),
      }));
    } catch (err) {
      if (!/HTTP (403|404)/.test((err as Error).message)) throw err;
    }

    const batch = this.applySyncBatch({
      accountId,
      address,
      provider: 'google',
      messages,
      events,
      contacts,
      ...(calendarSynced ? { calendarSyncWindow: { provider: 'google', startAt: nowIso, endAt: weekAheadIso } } : {}),
    });

    const updatedCfg: ProviderSyncConfig = {
      ...cfg,
      address,
    };
    if (nextHistoryId) updatedCfg.historyId = nextHistoryId;
    else delete updatedCfg.historyId;
    if (nextPendingIds.length > 0) updatedCfg.pendingMessageIds = nextPendingIds;
    else delete updatedCfg.pendingMessageIds;
    this.writeMetaJson('provider_sync_config', updatedCfg);

    return { ok: true, provider, ...batch, ...(personaSynced ? { personaSynced: true } : {}) };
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

    if (u.pathname === '/internal/cron-sync' && request.method === 'POST') {
      return json(await this.runEdgeSync());
    }

    if (u.pathname === '/link/configure' && request.method === 'POST') {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ ok: false, error: 'invalid_json' }, 400);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return json({ ok: false, error: 'invalid_config' }, 400);
      }
      const b = body as Record<string, unknown>;
      const nestedVault = b['githubVault'] && typeof b['githubVault'] === 'object' && !Array.isArray(b['githubVault'])
        ? (b['githubVault'] as Record<string, unknown>)
        : undefined;
      for (const obj of nestedVault ? [b, nestedVault] : [b]) {
        for (const k of Object.keys(obj)) {
          if (SECRET_CONFIG_KEYS.has(k)) {
            return json({ ok: false, error: `Secret field ${k} must be stored in Worker Env bindings, not SQLite meta` }, 400);
          }
        }
      }

      let providerConfigured = false;
      if (
        b['provider'] !== undefined ||
        b['clientId'] !== undefined ||
        b['accountId'] !== undefined ||
        b['address'] !== undefined ||
        b['tokenUrl'] !== undefined ||
        b['maxMessages'] !== undefined
      ) {
        const prev = this.readMetaJson<ProviderSyncConfig>('provider_sync_config');
        const rawProvider = b['provider'] ?? prev?.provider ?? 'google';
        if (rawProvider !== 'google' && rawProvider !== 'microsoft') {
          return json({ ok: false, error: 'invalid_provider' }, 400);
        }
        const accountId = typeof b['accountId'] === 'string' && b['accountId'].trim()
          ? b['accountId'].trim()
          : (prev?.accountId ?? 'primary');
        const address = typeof b['address'] === 'string' && b['address'].trim()
          ? b['address'].trim().toLowerCase()
          : prev?.address;
        const clientId = typeof b['clientId'] === 'string' && b['clientId'].trim()
          ? b['clientId'].trim()
          : prev?.clientId;
        const tokenUrl = typeof b['tokenUrl'] === 'string' && b['tokenUrl'].trim()
          ? b['tokenUrl'].trim()
          : prev?.tokenUrl;
        if (tokenUrl) {
          try {
            assertAllowedOrigin(tokenUrl, rawProvider === 'microsoft' ? MS_ALLOWED_HOSTS : GOOGLE_ALLOWED_HOSTS);
          } catch {
            return json({ ok: false, error: 'invalid_token_url' }, 400);
          }
        }
        let maxMessages = prev?.maxMessages;
        if (b['maxMessages'] !== undefined) {
          if (typeof b['maxMessages'] !== 'number' || !Number.isFinite(b['maxMessages'])) {
            return json({ ok: false, error: 'invalid_max_messages' }, 400);
          }
          maxMessages = Math.min(EDGE_SYNC_MAX_MESSAGES, Math.max(1, Math.trunc(b['maxMessages'])));
        }
        const sameTarget = prev && prev.provider === rawProvider && prev.accountId === accountId && !b['resetCursors'];
        const nextCfg: ProviderSyncConfig = {
          provider: rawProvider,
          accountId,
          ...(address ? { address } : {}),
          ...(clientId ? { clientId } : {}),
          ...(tokenUrl ? { tokenUrl } : {}),
          ...(maxMessages !== undefined ? { maxMessages } : {}),
          ...(sameTarget && prev?.historyId ? { historyId: prev.historyId } : {}),
          ...(sameTarget && prev?.deltaLink ? { deltaLink: prev.deltaLink } : {}),
          ...(sameTarget && prev?.pendingMessageIds ? { pendingMessageIds: prev.pendingMessageIds } : {}),
        };
        this.writeMetaJson('provider_sync_config', nextCfg);
        providerConfigured = true;
      }

      let vaultConfigured = false;
      const vSource = nestedVault ?? b;
      if (
        vSource['repo'] !== undefined ||
        vSource['branch'] !== undefined ||
        vSource['styleUrl'] !== undefined ||
        vSource['initiativesUrl'] !== undefined
      ) {
        const nextVault: GitHubVaultConfig = {};
        if (vSource['repo'] !== undefined) {
          if (typeof vSource['repo'] !== 'string') return json({ ok: false, error: 'invalid_repo' }, 400);
          try {
            nextVault.repo = validateGitHubRepo(vSource['repo']);
          } catch {
            return json({ ok: false, error: 'invalid_repo' }, 400);
          }
        }
        if (vSource['branch'] !== undefined) {
          if (typeof vSource['branch'] !== 'string') return json({ ok: false, error: 'invalid_branch' }, 400);
          try {
            nextVault.branch = validateGitHubBranch(vSource['branch']);
          } catch {
            return json({ ok: false, error: 'invalid_branch' }, 400);
          }
        }
        if (vSource['styleUrl'] !== undefined) {
          if (typeof vSource['styleUrl'] !== 'string') return json({ ok: false, error: 'invalid_vault_url' }, 400);
          try {
            assertAllowedOrigin(vSource['styleUrl'].trim(), GITHUB_VAULT_ALLOWED_HOSTS);
            nextVault.styleUrl = vSource['styleUrl'].trim();
          } catch {
            return json({ ok: false, error: 'invalid_vault_url' }, 400);
          }
        }
        if (vSource['initiativesUrl'] !== undefined) {
          if (typeof vSource['initiativesUrl'] !== 'string') return json({ ok: false, error: 'invalid_vault_url' }, 400);
          try {
            assertAllowedOrigin(vSource['initiativesUrl'].trim(), GITHUB_VAULT_ALLOWED_HOSTS);
            nextVault.initiativesUrl = vSource['initiativesUrl'].trim();
          } catch {
            return json({ ok: false, error: 'invalid_vault_url' }, 400);
          }
        }
        this.writeMetaJson('github_vault_config', nextVault);
        vaultConfigured = true;
      }

      return json({ ok: true, providerConfigured, vaultConfigured });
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

    if (u.pathname.startsWith('/api/') && request.method === 'POST') {
      const scopes = parseScopeSet(request.headers.get('x-assistwen-scope'));
      if (!scopes.has('assistwen:propose')) {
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

    if (u.pathname === '/api/contacts' && request.method === 'GET') {
      const minVipRaw = u.searchParams.get('minVip');
      const limitRaw = u.searchParams.get('limit');
      const minVip = minVipRaw !== null && Number.isFinite(Number(minVipRaw))
        ? Math.max(0, Math.trunc(Number(minVipRaw)))
        : 0;
      const limit = limitRaw !== null && Number.isFinite(Number(limitRaw))
        ? Math.min(100, Math.max(1, Math.trunc(Number(limitRaw))))
        : 50;
      return json({ contacts: listVipContacts(this.sql, minVip, limit) });
    }

    if (u.pathname === '/api/contacts' && request.method === 'POST') {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return json({ error: 'invalid_contact' }, 400);
      }
      const b = body as Record<string, unknown>;
      const rawAddr = typeof b['addr'] === 'string' ? b['addr'] : typeof b['email'] === 'string' ? b['email'] : '';
      const email = rawAddr.trim().toLowerCase();
      const at = email.lastIndexOf('@');
      if (at < 1 || at === email.length - 1) {
        return json({ error: 'invalid_contact' }, 400);
      }
      const vipRaw = b['vipTier'];
      if (vipRaw !== undefined && (typeof vipRaw !== 'number' || !Number.isFinite(vipRaw) || vipRaw < 0 || vipRaw > 3)) {
        return json({ error: 'invalid_contact' }, 400);
      }
      const existing = this.sql.all<{
        name: string | null;
        org_domain: string;
        vip_tier: number;
        response_sla_hours: number;
        thread_count: number;
        last_contact_at: string | null;
        provider: string;
        notes: string | null;
      }>(
        'SELECT name, org_domain, vip_tier, response_sla_hours, thread_count, last_contact_at, provider, notes FROM contacts WHERE email = ?',
        email,
      )[0];
      const vipTier = vipRaw !== undefined ? Math.trunc(vipRaw) : (existing?.vip_tier ?? 0);
      const orgDomain = typeof b['orgDomain'] === 'string' && b['orgDomain'].trim()
        ? b['orgDomain'].trim().toLowerCase()
        : (existing?.org_domain ?? email.slice(at + 1));
      const name = typeof b['name'] === 'string' ? b['name'].trim() || null : (existing?.name ?? null);
      const responseSlaHours = typeof b['responseSlaHours'] === 'number' && Number.isFinite(b['responseSlaHours']) && b['responseSlaHours'] > 0
        ? Math.trunc(b['responseSlaHours'])
        : (existing?.response_sla_hours ?? 24);
      const notes = typeof b['notes'] === 'string' ? b['notes'] : (existing?.notes ?? null);
      upsertContact(this.sql, {
        email,
        name,
        orgDomain,
        vipTier,
        responseSlaHours,
        threadCount: existing?.thread_count ?? 0,
        lastContactAt: existing?.last_contact_at ?? null,
        provider: existing?.provider ?? 'google',
        notes,
      });
      return json({ ok: true, email, vipTier });
    }

    if (u.pathname === '/api/persona' && request.method === 'GET') {
      const persona = getPersonaProfile(this.sql) ?? {
        id: 1 as const,
        initiativesMd: '',
        styleMd: '',
        standingReplies: {},
        styleAttunementPct: 80,
        activeJokers: ['dawn_shield'],
        restDays: [],
        updatedAt: new Date(0).toISOString(),
      };
      return json({ persona });
    }

    if (u.pathname === '/api/persona' && request.method === 'POST') {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return json({ error: 'invalid_persona' }, 400);
      }
      const b = body as Record<string, unknown>;
      const input: {
        initiativesMd?: string;
        styleMd?: string;
        standingReplies?: Record<string, string>;
        styleAttunementPct?: number;
        activeJokers?: string[];
        restDays?: string[];
      } = {};
      if (b['initiativesMd'] !== undefined) {
        if (typeof b['initiativesMd'] !== 'string') return json({ error: 'invalid_persona' }, 400);
        input.initiativesMd = b['initiativesMd'];
      }
      if (b['styleMd'] !== undefined) {
        if (typeof b['styleMd'] !== 'string') return json({ error: 'invalid_persona' }, 400);
        input.styleMd = b['styleMd'];
      }
      if (b['styleAttunementPct'] !== undefined) {
        if (typeof b['styleAttunementPct'] !== 'number' || !Number.isFinite(b['styleAttunementPct'])) {
          return json({ error: 'invalid_persona' }, 400);
        }
        input.styleAttunementPct = b['styleAttunementPct'];
      }
      if (b['standingReplies'] !== undefined) {
        if (!b['standingReplies'] || typeof b['standingReplies'] !== 'object' || Array.isArray(b['standingReplies'])) {
          return json({ error: 'invalid_persona' }, 400);
        }
        const cleaned: Record<string, string> = {};
        for (const [k, v] of Object.entries(b['standingReplies'] as Record<string, unknown>)) {
          if (typeof v !== 'string') return json({ error: 'invalid_persona' }, 400);
          cleaned[k] = v;
        }
        input.standingReplies = cleaned;
      }
      if (b['activeJokers'] !== undefined) {
        if (!Array.isArray(b['activeJokers'])) return json({ error: 'invalid_jokers' }, 400);
        const jokers: string[] = [];
        for (const j of b['activeJokers']) {
          if (typeof j !== 'string' || !VALID_JOKER_IDS.has(j)) return json({ error: 'invalid_jokers' }, 400);
          if (!jokers.includes(j)) jokers.push(j);
          if (jokers.length >= MAX_ACTIVE_JOKERS) break;
        }
        input.activeJokers = jokers;
      }
      if (b['restDays'] !== undefined) {
        if (!Array.isArray(b['restDays'])) return json({ error: 'invalid_rest_days' }, 400);
        const days: string[] = [];
        for (const d of b['restDays']) {
          if (typeof d !== 'string') return json({ error: 'invalid_rest_days' }, 400);
          const clean = parseStrictIsoDate(d);
          if (!clean) return json({ error: 'invalid_rest_days' }, 400);
          if (!days.includes(clean)) days.push(clean);
        }
        input.restDays = days.sort();
      }
      upsertPersonaProfile(this.sql, input);
      return json({ ok: true, persona: getPersonaProfile(this.sql) });
    }

    if (u.pathname === '/api/deck-purity' && request.method === 'GET') {
      const row = this.sql.all<{
        total_count: number;
        human_count: number | null;
        newsletter_count: number | null;
        automated_count: number | null;
      }>(
        `SELECT
           COUNT(*) AS total_count,
           SUM(CASE WHEN sender_class = 'personal' THEN 1 ELSE 0 END) AS human_count,
           SUM(CASE WHEN sender_class IN ('marketing', 'list') THEN 1 ELSE 0 END) AS newsletter_count,
           SUM(CASE WHEN sender_class IN ('transactional', 'notification', 'security') THEN 1 ELSE 0 END) AS automated_count
         FROM messages`,
      )[0];
      const totalCount = row?.total_count ?? 0;
      const humanCount = row?.human_count ?? 0;
      const newsletterCount = row?.newsletter_count ?? 0;
      const automatedCount = row?.automated_count ?? 0;
      const deckPurityPct = computeDeckPurity(humanCount, totalCount);
      return json({ deckPurityPct, humanCount, newsletterCount, automatedCount, totalCount });
    }

    if (u.pathname === '/api/sync-now' && request.method === 'POST') {
      return json(await this.runEdgeSync());
    }

    if (u.pathname === '/api/jokers' && request.method === 'POST') {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return json({ error: 'invalid_jokers' }, 400);
      }
      const b = body as Record<string, unknown>;
      const rawList = b['jokers'] ?? b['activeJokers'];
      if (!Array.isArray(rawList)) {
        return json({ error: 'invalid_jokers' }, 400);
      }
      const activeJokers: string[] = [];
      for (const item of rawList) {
        if (typeof item !== 'string' || !VALID_JOKER_IDS.has(item)) {
          return json({ error: 'invalid_jokers' }, 400);
        }
        if (!activeJokers.includes(item)) activeJokers.push(item);
        if (activeJokers.length >= MAX_ACTIVE_JOKERS) break;
      }
      upsertPersonaProfile(this.sql, { activeJokers });
      this.writeMetaJson('active_jokers', activeJokers);
      return json({ ok: true, activeJokers });
    }

    if (u.pathname === '/api/rest-day' && request.method === 'POST') {
      let body: unknown = {};
      const rawText = await request.text();
      if (rawText.trim()) {
        try {
          body = JSON.parse(rawText);
        } catch {
          return json({ error: 'invalid_json' }, 400);
        }
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return json({ error: 'invalid_rest_day' }, 400);
      }
      const b = body as Record<string, unknown>;
      const rawDate = typeof b['date'] === 'string'
        ? b['date']
        : typeof b['isoDate'] === 'string'
          ? b['isoDate']
          : new Date().toISOString().slice(0, 10);
      const day = parseStrictIsoDate(rawDate);
      if (!day) {
        return json({ error: 'invalid_rest_day' }, 400);
      }
      const action = b['action'];
      const current = getPersonaProfile(this.sql)?.restDays ?? [];
      const exists = current.includes(day);
      let restDays: string[];
      if (action === 'add') {
        restDays = exists ? [...current] : [...current, day].sort();
      } else if (action === 'remove') {
        restDays = current.filter((d) => d !== day);
      } else {
        restDays = exists ? current.filter((d) => d !== day) : [...current, day].sort();
      }
      upsertPersonaProfile(this.sql, { restDays });
      this.writeMetaJson('rest_days', restDays);
      return json({ ok: true, date: day, restDays });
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
