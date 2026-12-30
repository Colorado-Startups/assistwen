// SPDX-License-Identifier: Apache-2.0
// Assistwen Cloudflare Worker entrypoint: routes public health/OAuth metadata,
// owner-approved OAuth 2.1 /authorize + /token, authenticated /mcp, HMAC /link, and HUD assets.

import { formatSessionCookie, parseCookies } from '@colorado-startups/character-kit/worker';
import {
  constantTimeEqual,
  oauthAuthorizationServerMetadata,
  oauthProtectedResourceMetadata,
  verifyBearerHeader,
  verifyLinkHmac,
} from './auth.ts';

const OWNER_SESSION_COOKIE = 'assistwen_session';
const OWNER_SESSION_TTL_SEC = 8 * 3600;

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

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers(extraHeaders);
  headers.set('content-type', 'application/json; charset=utf-8');
  headers.set('x-content-type-options', 'nosniff');
  return new Response(JSON.stringify(data), { status, headers });
}

function isSameOriginBrowserRequest(request: Request, origin: string): boolean {
  const originHeader = request.headers.get('origin');
  if (originHeader !== null && originHeader !== origin) return false;
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite !== null && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  return true;
}

type SessionVerifyResult =
  | { readonly valid: true; readonly csrfToken: string; readonly expiresAtMs: number }
  | { readonly valid: false };

async function verifySessionCookie(request: Request, stub: SpireStub, origin: string): Promise<{
  readonly token: string | null;
  readonly result: SessionVerifyResult;
  readonly verifyFailed?: boolean;
}> {
  const token = parseCookies(request).get(OWNER_SESSION_COOKIE)?.trim() || null;
  if (!token) return { token: null, result: { valid: false } };
  const res = await stub.fetch(
    new Request(`${origin}/internal/session/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    }),
  );
  if (!res.ok) return { token, result: { valid: false }, verifyFailed: true };
  const data = (await res.json()) as { valid?: boolean; csrfToken?: string; expiresAtMs?: number };
  if (!data.valid || typeof data.csrfToken !== 'string' || typeof data.expiresAtMs !== 'number') {
    return { token, result: { valid: false } };
  }
  return { token, result: { valid: true, csrfToken: data.csrfToken, expiresAtMs: data.expiresAtMs } };
}

type AuthResult =
  | { readonly authorized: true; readonly scope: string; readonly isOwner: boolean }
  | { readonly authorized: false; readonly status?: 401 | 403; readonly error?: string };

async function isAuthorizedRequest(
  request: Request,
  env: Env,
  stub: SpireStub,
  origin: string,
  allowSessionCookie = false,
): Promise<AuthResult> {
  const authHeader = request.headers.get('authorization');
  if (verifyBearerHeader(authHeader, env.MCP_BEARER_TOKEN)) {
    return { authorized: true, scope: 'assistwen:read assistwen:propose', isOwner: true };
  }
  if (authHeader && authHeader.startsWith('Bearer ')) {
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
  if (allowSessionCookie) {
    const { result } = await verifySessionCookie(request, stub, origin);
    if (!result.valid) return { authorized: false };
    const isSafeMethod = request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS';
    if (!isSafeMethod) {
      const csrfHeader = request.headers.get('x-assistwen-csrf')?.trim() ?? '';
      if (!isSameOriginBrowserRequest(request, origin) || !csrfHeader || !constantTimeEqual(csrfHeader, result.csrfToken)) {
        return { authorized: false, status: 403, error: 'csrf_failed' };
      }
    }
    return { authorized: true, scope: 'assistwen:read assistwen:propose', isOwner: true };
  }
  return { authorized: false };
}

async function handleApiSessionRoute(request: Request, env: Env, stub: SpireStub, u: URL): Promise<Response> {
  const secure = u.protocol === 'https:';
  const baseHeaders = { 'cache-control': 'no-store' };
  if (request.method === 'GET') {
    if (verifyBearerHeader(request.headers.get('authorization'), env.MCP_BEARER_TOKEN)) {
      return json({ authenticated: true, via: 'bearer', role: 'owner' }, 200, baseHeaders);
    }
    const { result } = await verifySessionCookie(request, stub, u.origin);
    if (result.valid) {
      return json(
        {
          authenticated: true,
          via: 'session',
          role: 'owner',
          csrfToken: result.csrfToken,
          expiresAt: new Date(result.expiresAtMs).toISOString(),
        },
        200,
        baseHeaders,
      );
    }
    return json({ authenticated: false }, 200, baseHeaders);
  }
  if (request.method === 'POST') {
    if (!isSameOriginBrowserRequest(request, u.origin)) {
      return json({ ok: false, error: 'csrf_origin_mismatch' }, 403, baseHeaders);
    }
    let ownerAuthorized = verifyBearerHeader(request.headers.get('authorization'), env.MCP_BEARER_TOKEN);
    if (!ownerAuthorized) {
      try {
        const body = (await request.json()) as { ownerToken?: unknown };
        const presented = typeof body?.ownerToken === 'string' ? body.ownerToken.trim() : '';
        if (presented && env.MCP_BEARER_TOKEN && constantTimeEqual(presented, env.MCP_BEARER_TOKEN)) {
          ownerAuthorized = true;
        }
      } catch {
        ownerAuthorized = false;
      }
    }
    if (!ownerAuthorized) {
      return json({ ok: false, error: 'invalid_owner_token' }, 401, baseHeaders);
    }
    const issuedRes = await stub.fetch(new Request(`${u.origin}/internal/session/issue`, { method: 'POST' }));
    if (!issuedRes.ok) return json({ ok: false, error: 'session_issue_failed' }, 500, baseHeaders);
    const issued = (await issuedRes.json()) as { token: string; csrfToken: string; expiresAtMs: number };
    const cookie = formatSessionCookie(OWNER_SESSION_COOKIE, issued.token, OWNER_SESSION_TTL_SEC, {
      sameSite: 'Strict',
      path: '/',
      secure,
    });
    return json(
      {
        ok: true,
        authenticated: true,
        csrfToken: issued.csrfToken,
        expiresAt: new Date(issued.expiresAtMs).toISOString(),
      },
      200,
      { ...baseHeaders, 'set-cookie': cookie },
    );
  }
  if (request.method === 'DELETE') {
    if (!isSameOriginBrowserRequest(request, u.origin)) {
      return json({ ok: false, error: 'csrf_origin_mismatch' }, 403, baseHeaders);
    }
    const hasBearerOwner = verifyBearerHeader(request.headers.get('authorization'), env.MCP_BEARER_TOKEN);
    const { token, result, verifyFailed } = await verifySessionCookie(request, stub, u.origin);
    if (verifyFailed && !hasBearerOwner) {
      return json({ ok: false, error: 'session_verify_failed' }, 500, baseHeaders);
    }
    if (result.valid && !hasBearerOwner) {
      const csrfHeader = request.headers.get('x-assistwen-csrf')?.trim() ?? '';
      if (!csrfHeader || !constantTimeEqual(csrfHeader, result.csrfToken)) {
        return json({ ok: false, error: 'invalid_csrf_token' }, 403, baseHeaders);
      }
    }
    if (token) {
      await stub.fetch(
        new Request(`${u.origin}/internal/session/revoke`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token }),
        }),
      );
    }
    const expiredCookie = formatSessionCookie(OWNER_SESSION_COOKIE, '', 0, {
      sameSite: 'Strict',
      path: '/',
      secure,
    });
    return json({ ok: true, authenticated: false }, 200, { ...baseHeaders, 'set-cookie': expiredCookie });
  }
  return json({ error: 'method_not_allowed' }, 405, baseHeaders);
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
    if (u.pathname === '/api/session') return handleApiSessionRoute(request, env, stub, u);
    if (u.pathname.startsWith('/api/')) {
      const auth = await isAuthorizedRequest(request, env, stub, u.origin, true);
      if (!auth.authorized) return json({ error: auth.error ?? 'Unauthorized' }, auth.status ?? 401);
      return stub.fetch(forwardWithAuth(request, auth.scope, auth.isOwner));
    }
    if (u.pathname === '/internal' || u.pathname.startsWith('/internal/')) return json({ error: 'Forbidden' }, 403);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return json({ ok: true, service: 'assistwen-spire', mcp: `${u.origin}/mcp` });
  },
};
