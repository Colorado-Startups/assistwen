// SPDX-License-Identifier: Apache-2.0
// Assistwen Cloudflare Worker entrypoint: routes public health/OAuth metadata,
// owner-approved OAuth 2.1 /authorize + /token, authenticated /mcp, HMAC /link, and HUD assets.

import {
  constantTimeEqual,
  oauthAuthorizationServerMetadata,
  oauthProtectedResourceMetadata,
  verifyBearerHeader,
  verifyLinkHmac,
} from './auth.ts';

export { AssistwenSpire } from './do.ts';

export interface SpireStub {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  readonly SPIRE: {
    idFromName(name: string): unknown;
    get(id: unknown): SpireStub;
  };
  readonly ASSETS?: { fetch(request: Request): Promise<Response> };
  readonly LINK_HMAC_SECRET?: string;
  readonly MCP_BEARER_TOKEN?: string;
  readonly SPIRE_NAME?: string;
  readonly GOOGLE_CLIENT_SECRET?: string;
  readonly GOOGLE_REFRESH_TOKEN?: string;
  readonly MICROSOFT_CLIENT_SECRET?: string;
  readonly MICROSOFT_REFRESH_TOKEN?: string;
  readonly GITHUB_VAULT_TOKEN?: string;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' },
  });
}

type AuthResult =
  | { readonly authorized: true; readonly scope: string; readonly isOwner: boolean }
  | { readonly authorized: false };

async function isAuthorizedRequest(request: Request, env: Env, stub: SpireStub, origin: string): Promise<AuthResult> {
  const authHeader = request.headers.get('authorization');
  if (verifyBearerHeader(authHeader, env.MCP_BEARER_TOKEN)) {
    return { authorized: true, scope: 'assistwen:read assistwen:propose', isOwner: true };
  }
  if (!authHeader || !authHeader.startsWith('Bearer ')) return { authorized: false };
  const presented = authHeader.slice('Bearer '.length).trim();
  if (!presented) return { authorized: false };
  const check = await stub.fetch(
    new Request(`${origin}/internal/oauth/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: presented }),
    }),
  );
  if (!check.ok) return { authorized: false };
  const data = (await check.json()) as { valid?: boolean; scope?: string };
  if (!data.valid) return { authorized: false };
  return {
    authorized: true,
    scope: typeof data.scope === 'string' && data.scope.trim() ? data.scope : 'assistwen:read',
    isOwner: false,
  };
}

function forwardWithAuth(request: Request, scope: string, isOwner: boolean): Request {
  const headers = new Headers(request.headers);
  headers.delete('x-assistwen-scope');
  headers.delete('x-assistwen-owner');
  headers.set('x-assistwen-scope', scope);
  headers.set('x-assistwen-owner', isOwner ? '1' : '0');
  return new Request(request, { headers });
}

async function handleAuthorizeRoute(request: Request, env: Env, stub: SpireStub, u: URL): Promise<Response> {
  if (request.method === 'GET') {
    return stub.fetch(new Request(`${u.origin}/oauth/authorize${u.search}`, { method: 'GET', headers: request.headers }));
  }
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const ct = (request.headers.get('content-type') ?? '').toLowerCase();
  const raw = await request.text();
  let authorized = verifyBearerHeader(request.headers.get('authorization'), env.MCP_BEARER_TOKEN);
  if (!authorized && ct.includes('application/x-www-form-urlencoded') && env.MCP_BEARER_TOKEN) {
    const ownerToken = new URLSearchParams(raw).get('owner_token') ?? '';
    if (ownerToken && constantTimeEqual(ownerToken, env.MCP_BEARER_TOKEN)) authorized = true;
  }
  if (!authorized) return json({ error: 'Owner authorization required' }, 401);
  return stub.fetch(new Request(`${u.origin}/oauth/authorize`, { method: 'POST', headers: request.headers, body: raw }));
}

async function handleLinkProxyRoute(request: Request, env: Env, stub: SpireStub): Promise<Response> {
  const sig = request.headers.get('x-assistwen-sig');
  const ts = request.headers.get('x-assistwen-ts');
  if (request.method === 'GET' || request.method === 'HEAD') {
    const ok = await verifyLinkHmac(env.LINK_HMAC_SECRET, sig, ts, '');
    return ok ? stub.fetch(request) : json({ error: 'Invalid or expired HMAC signature on /link' }, 401);
  }
  const rawBody = await request.text();
  const ok = await verifyLinkHmac(env.LINK_HMAC_SECRET, sig, ts, rawBody);
  if (!ok) return json({ error: 'Invalid or expired HMAC signature on /link' }, 401);
  return stub.fetch(new Request(request.url, { method: request.method, headers: request.headers, body: rawBody }));
}

async function handleMcpProxyRoute(request: Request, env: Env, stub: SpireStub, u: URL): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { allow: 'POST, OPTIONS' } });
  }
  const auth = await isAuthorizedRequest(request, env, stub, u.origin);
  if (!auth.authorized) {
    return new Response(JSON.stringify({ error: 'Bearer token required for /mcp' }), {
      status: 401,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'www-authenticate': `Bearer resource_metadata="${u.origin}/.well-known/oauth-protected-resource"`,
      },
    });
  }
  return stub.fetch(forwardWithAuth(request, auth.scope, auth.isOwner));
}

export async function scheduled(_controller: unknown, env: Env): Promise<void> {
  const spireName = env.SPIRE_NAME?.trim() || 'assistwen-spire';
  const stub = env.SPIRE.get(env.SPIRE.idFromName(spireName));
  await stub.fetch(new Request('https://spire.internal/internal/cron-sync', { method: 'POST' }));
}

export default {
  scheduled,
  async fetch(request: Request, env: Env): Promise<Response> {
    const u = new URL(request.url);
    const stub = env.SPIRE.get(env.SPIRE.idFromName(env.SPIRE_NAME?.trim() || 'assistwen-spire'));

    if (u.pathname === '/health') {
      if ((request.headers.get('upgrade') ?? '').toLowerCase() === 'websocket') {
        return json({ error: 'WebSocket upgrades must use signed /link' }, 403);
      }
      if (request.method === 'GET') return stub.fetch(request);
    }
    if (u.pathname === '/.well-known/oauth-protected-resource') return json(oauthProtectedResourceMetadata(u.origin));
    if (u.pathname === '/.well-known/oauth-authorization-server') return json(oauthAuthorizationServerMetadata(u.origin));
    if (u.pathname === '/register') return stub.fetch(request);
    if (u.pathname === '/authorize') return handleAuthorizeRoute(request, env, stub, u);
    if (u.pathname === '/token') {
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
      return stub.fetch(new Request(`${u.origin}/oauth/token`, { method: 'POST', headers: request.headers, body: await request.text() }));
    }
    if (u.pathname === '/link' || u.pathname.startsWith('/link/')) return handleLinkProxyRoute(request, env, stub);
    if (u.pathname === '/mcp') return handleMcpProxyRoute(request, env, stub, u);
    if (u.pathname.startsWith('/api/')) {
      const auth = await isAuthorizedRequest(request, env, stub, u.origin);
      return auth.authorized ? stub.fetch(forwardWithAuth(request, auth.scope, auth.isOwner)) : json({ error: 'Unauthorized' }, 401);
    }
    if (u.pathname === '/internal' || u.pathname.startsWith('/internal/')) return json({ error: 'Forbidden' }, 403);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return json({ ok: true, service: 'assistwen-spire', mcp: `${u.origin}/mcp` });
  },
};
