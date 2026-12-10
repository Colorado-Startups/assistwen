// SPDX-License-Identifier: Apache-2.0
// MailadrielSpire SQLite Durable Object with FTS5 and WebSocket Hibernation API ($0 no-card tier).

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
import {
  registerDcrClient,
  verifyPkceCodeExchange,
  type AuthCodeRecord,
  type RegisteredClient,
} from './auth.ts';

export interface DurableContextLike {
  readonly storage: DurableStorage;
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> | T;
  acceptWebSocket?(ws: unknown): void;
  setWebSocketAutoResponse?(pair: unknown): void;
  getWebSockets?(): unknown[];
}

export interface WebSocketPairFactory {
  create(): [unknown, unknown];
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' },
  });
}

export class MailadrielSpire {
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

  /** Stores a dynamically registered OAuth 2.1 public PKCE client in Durable Object meta/OAuth table. */
  saveDcrClient(client: RegisteredClient): void {
    this.sql.run(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      `oauth_client:${client.clientId}`,
      JSON.stringify(client),
    );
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

  private applySyncBatch(payload: Record<string, unknown>): { readonly syncedMessages: number; readonly syncedEvents: number; readonly syncedScrolls: number } {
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
            String(m['threadKey'] ?? threadKeyFor(subject)),
            String(m['fromAddr'] ?? ''),
            JSON.stringify(Array.isArray(m['toAddrs']) ? m['toAddrs'] : []),
            subject,
            String(m['date'] ?? new Date().toISOString()),
            String(m['folder'] ?? 'INBOX'),
            m['isFromOwner'] ? 1 : 0,
            typeof m['bodyText'] === 'string' ? m['bodyText'] : '',
            JSON.stringify(Array.isArray(m['attachmentNames']) ? m['attachmentNames'] : []),
            typeof m['senderClass'] === 'string' ? m['senderClass'] : 'personal',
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
            startAt: String(ev['startAt']),
            endAt: String(ev['endAt']),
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
            modifiedAt: String(sc['modifiedAt'] ?? new Date().toISOString()),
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

    if (request.headers.get('upgrade') === 'websocket') {
      if (this.wsFactory && typeof this.ctx.acceptWebSocket === 'function') {
        const [client, server] = this.wsFactory.create();
        this.ctx.acceptWebSocket(server);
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
      return json({ ok: true, durableObject: 'MailadrielSpire', edge: 'cloudflare-free-workers' });
    }

    if (u.pathname === '/mcp') {
      return handleMcpRequest(this.sql, request);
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
      } catch (err) {
        return json({ error: 'invalid_client_metadata', error_description: err instanceof Error ? err.message : String(err) }, 400);
      }
    }

    if (u.pathname === '/internal/oauth/issue' && request.method === 'POST') {
      const rec = (await request.json()) as AuthCodeRecord;
      if (!this.getDcrClient(rec.clientId)) {
        return json({ error: 'invalid_client' }, 400);
      }
      this.issueAuthCode(rec);
      return json({ ok: true });
    }

    if (u.pathname === '/internal/oauth/exchange' && request.method === 'POST') {
      const { code, clientId, redirectUri, codeVerifier } = (await request.json()) as {
        code: string;
        clientId: string;
        redirectUri: string;
        codeVerifier: string;
      };
      const record = this.consumeAuthCode(code);
      if (!record) return json({ ok: false, error: 'invalid_grant' }, 400);
      const valid = await verifyPkceCodeExchange(record, { clientId, redirectUri, codeVerifier });
      return json({ ok: valid, scope: record.scope }, valid ? 200 : 400);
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
        id: string;
        digestSha256: string;
        state: 'sealed' | 'recalled' | 'released' | 'cancelled';
      };
      const ok = decideApproval(this.sql, body.id, body.digestSha256, body.state);
      return json({ ok, id: body.id, state: body.state }, ok ? 200 : 409);
    }

    if (u.pathname === '/api/spire' && request.method === 'GET') {
      const prof = this.sql.all('SELECT clarity_xp, rank_key, streak_days, accuracy_shield, culls_count FROM game_profile WHERE id = 1')[0];
      return json(prof ?? {});
    }

    if (u.pathname === '/api/hand' && request.method === 'GET') {
      const cards = this.sql.all(
        "SELECT id, message_id, thread_key, from_addr, subject, date, sender_class FROM messages WHERE is_from_owner = 0 AND folder NOT IN ('Archive', 'Records') ORDER BY date DESC LIMIT 5",
      );
      return json({ hand: cards });
    }

    return json({ error: 'Not found' }, 404);
  }
}
