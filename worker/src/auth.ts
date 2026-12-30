// SPDX-License-Identifier: Apache-2.0
// OAuth 2.1 DCR + PKCE S256 metadata/handlers and HMAC-SHA256 /link verification.
// Zero node:* imports so Cloudflare Workers run directly under Web Crypto.

import { createAuthGate } from '@colorado-startups/character-kit/worker';
import { computePkceChallenge } from '../../src/providers/pkce.ts';

export interface RegisteredClient {
  readonly clientId: string;
  readonly redirectUris: string[];
  readonly clientName: string;
}

export interface AuthCodeRecord {
  readonly code: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly scope: string;
  readonly expiresAtMs: number;
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bytesA = new TextEncoder().encode(a);
  const bytesB = new TextEncoder().encode(b);
  const max = Math.max(bytesA.length, bytesB.length);
  let diff = bytesA.length ^ bytesB.length;
  for (let i = 0; i < max; i += 1) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

/** Validates redirect_uri strictly (https://, http://127.0.0.1, http://localhost only). */
export function isAllowedRedirectUri(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol === 'https:') return Boolean(u.hostname);
  if (u.protocol === 'http:') {
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  }
  return false;
}

/** Validates Dynamic Client Registration payloads and returns registered metadata. */
export function registerDcrClient(payload: unknown): RegisteredClient {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Registration payload must be a JSON object');
  }
  const obj = payload as Record<string, unknown>;
  const rawUris = obj['redirect_uris'];
  if (!Array.isArray(rawUris) || rawUris.length === 0) {
    throw new Error('redirect_uris must be a non-empty array');
  }
  const redirectUris = rawUris.map((u) => {
    if (typeof u !== 'string' || !isAllowedRedirectUri(u)) {
      throw new Error(`Disallowed redirect_uri: ${String(u)}`);
    }
    return u;
  });
  const clientName = typeof obj['client_name'] === 'string' && obj['client_name'].trim()
    ? obj['client_name'].trim().slice(0, 80)
    : 'Assistwen MCP Client';
  const rand = new Uint8Array(12);
  crypto.getRandomValues(rand);
  const clientId = 'astc_' + Array.from(rand, (b) => b.toString(16).padStart(2, '0')).join('');
  return { clientId, redirectUris, clientName };
}

/** Verifies PKCE code_verifier matches S256 challenge and exchanges authorization code. */
export async function verifyPkceCodeExchange(
  record: AuthCodeRecord,
  params: { readonly clientId: string; readonly redirectUri: string; readonly codeVerifier: string; readonly nowMs?: number },
): Promise<boolean> {
  if ((params.nowMs ?? Date.now()) > record.expiresAtMs) return false;
  if (record.clientId !== params.clientId || record.redirectUri !== params.redirectUri) return false;
  if (params.codeVerifier.length < 43 || params.codeVerifier.length > 128) return false;
  const computed = await computePkceChallenge(params.codeVerifier);
  return constantTimeEqual(computed, record.codeChallenge);
}

/** Computes lowercase hex HMAC-SHA256 signature over `<timestamp>.<body>`. */
export async function signLinkPayload(secret: string, timestampSec: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestampSec}.${rawBody}`));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Verifies `/link` HMAC signature and timestamp freshness window (<= 300s). */
export async function verifyLinkHmac(
  secret: string | undefined,
  signatureHex: string | null,
  timestampHeader: string | null,
  rawBody: string,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!secret || !signatureHex || !timestampHeader) return false;
  const ts = Number.parseInt(timestampHeader, 10);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(nowMs / 1000) - ts) > 300) {
    return false;
  }
  const expected = await signLinkPayload(secret, timestampHeader, rawBody);
  return constantTimeEqual(expected, signatureHex.trim().toLowerCase());
}

/** Extracts bearer token from `Authorization: Bearer ...` and checks constant-time equality. */
export function verifyBearerHeader(authHeader: string | null, expectedSecret: string | undefined): boolean {
  if (!expectedSecret || !authHeader) return false;
  const prefix = 'Bearer ';
  if (!authHeader.startsWith(prefix)) return false;
  const presented = authHeader.slice(prefix.length).trim();
  if (!presented) return false;
  return constantTimeEqual(presented, expectedSecret);
}

function createOAuthMetadataGate(origin: string) {
  return createAuthGate({
    mode: 'oauth',
    verifyToken: () => false,
    scopesSupported: ['assistwen:read', 'assistwen:propose'],
    authorizationServer: {
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      registration_endpoint: `${origin}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['assistwen:read', 'assistwen:propose'],
    },
  });
}

export function oauthProtectedResourceMetadata(origin: string): Record<string, unknown> {
  return createOAuthMetadataGate(origin).protectedResourceMetadata(origin, '/mcp')!;
}

export function oauthAuthorizationServerMetadata(origin: string): Record<string, unknown> {
  return createOAuthMetadataGate(origin).authorizationServerMetadata(origin)!;
}
