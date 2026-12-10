// SPDX-License-Identifier: Apache-2.0
// Mailadriel Cloudflare Worker entrypoint: routes public health/OAuth metadata,
// authenticated /mcp, HMAC-signed /link ingress, and static HUD assets.

import {
  oauthAuthorizationServerMetadata,
  oauthProtectedResourceMetadata,
  verifyBearerHeader,
  verifyLinkHmac,
} from './auth.ts';

export { MailadrielSpire } from './do.ts';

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
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const u = new URL(request.url);
    const spireName = env.SPIRE_NAME?.trim() || 'mailadriel-spire';
    const stub = env.SPIRE.get(env.SPIRE.idFromName(spireName));

    if (u.pathname === '/health' && request.method === 'GET') {
      return stub.fetch(request);
    }
    if (u.pathname === '/.well-known/oauth-protected-resource') {
      return json(oauthProtectedResourceMetadata(u.origin));
    }
    if (u.pathname === '/.well-known/oauth-authorization-server') {
      return json(oauthAuthorizationServerMetadata(u.origin));
    }
    if (u.pathname === '/register') {
      return stub.fetch(request);
    }

    if (u.pathname.startsWith('/link/')) {
      const rawBody = await request.text();
      const ok = await verifyLinkHmac(
        env.LINK_HMAC_SECRET,
        request.headers.get('x-mailadriel-sig'),
        request.headers.get('x-mailadriel-ts'),
        rawBody,
      );
      if (!ok) {
        return json({ error: 'Invalid or expired HMAC signature on /link' }, 401);
      }
      return stub.fetch(new Request(request.url, { method: request.method, headers: request.headers, body: rawBody }));
    }

    if (u.pathname === '/mcp') {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: { allow: 'POST, OPTIONS' } });
      }
      if (!verifyBearerHeader(request.headers.get('authorization'), env.MCP_BEARER_TOKEN)) {
        return new Response(JSON.stringify({ error: 'Bearer token required for /mcp' }), {
          status: 401,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'www-authenticate': `Bearer resource_metadata="${u.origin}/.well-known/oauth-protected-resource"`,
          },
        });
      }
      return stub.fetch(request);
    }

    if (u.pathname.startsWith('/api/')) {
      if (!verifyBearerHeader(request.headers.get('authorization'), env.MCP_BEARER_TOKEN)) {
        return json({ error: 'Unauthorized' }, 401);
      }
      return stub.fetch(request);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return json({ ok: true, service: 'mailadriel-spire', mcp: `${u.origin}/mcp` });
  },
};
