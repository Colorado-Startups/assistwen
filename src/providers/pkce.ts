// SPDX-License-Identifier: Apache-2.0
// Portable OAuth 2.0 PKCE S256 helpers using Web Crypto + fetch.
// Zero node:* imports so Node, Cloudflare Workers, and Browsers share one implementation.

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
  readonly method: 'S256';
}

export interface OAuthTokenResponse {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly expiresIn: number;
  readonly scope: string;
  readonly tokenType: string;
}

/** Encodes raw bytes using RFC 4648 base64url without padding. */
export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) {
    bin += String.fromCharCode(b);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** Computes an RFC 7636 PKCE `S256` challenge from a code_verifier string. */
export async function computePkceChallenge(verifier: string): Promise<string> {
  const bytes = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return base64UrlEncode(new Uint8Array(digest));
}

/** Generates a random 43-char code_verifier and its `S256` challenge. */
export async function createPkcePair(): Promise<PkcePair> {
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const verifier = base64UrlEncode(random);
  const challenge = await computePkceChallenge(verifier);
  return { verifier, challenge, method: 'S256' };
}

/** Validates HTTPS URLs against an explicit host allowlist before sending bearer tokens. */
export function assertAllowedOrigin(rawUrl: string, allowedHosts: readonly string[]): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:' || !allowedHosts.includes(url.hostname)) {
    throw new Error(`Disallowed origin host: ${url.hostname}`);
  }
  return url;
}

async function postTokenRequest(
  fetchFn: typeof fetch,
  tokenUrl: string,
  allowedHosts: readonly string[],
  body: URLSearchParams,
): Promise<OAuthTokenResponse> {
  assertAllowedOrigin(tokenUrl, allowedHosts);
  const res = await fetchFn(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`OAuth token exchange failed (HTTP ${res.status})`);
  }
  const raw = (await res.json()) as Record<string, unknown>;
  if (typeof raw['access_token'] !== 'string' || !raw['access_token']) {
    throw new Error('OAuth token response missing access_token');
  }
  return {
    accessToken: raw['access_token'],
    ...(typeof raw['refresh_token'] === 'string' && raw['refresh_token'] ? { refreshToken: raw['refresh_token'] } : {}),
    expiresIn: typeof raw['expires_in'] === 'number' ? raw['expires_in'] : 3600,
    scope: typeof raw['scope'] === 'string' ? raw['scope'] : '',
    tokenType: typeof raw['token_type'] === 'string' ? raw['token_type'] : 'Bearer',
  };
}

/** Exchanges a PKCE authorization code via standard form-encoded POST without logging credentials. */
export async function exchangeAuthorizationCode(
  fetchFn: typeof fetch,
  params: {
    readonly tokenUrl: string;
    readonly allowedHosts: readonly string[];
    readonly clientId: string;
    readonly clientSecret?: string;
    readonly code: string;
    readonly redirectUri: string;
    readonly codeVerifier: string;
  },
): Promise<OAuthTokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: params.clientId,
    code: params.code,
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
  });
  const cleanSecret = params.clientSecret?.trim();
  if (cleanSecret) {
    body.set('client_secret', cleanSecret);
  }
  return postTokenRequest(fetchFn, params.tokenUrl, params.allowedHosts, body);
}

/** Refreshes an OAuth 2.0 access token via form-encoded POST over an allowlisted HTTPS origin. */
export async function refreshAccessToken(
  fetchFn: typeof fetch,
  params: {
    readonly tokenUrl: string;
    readonly allowedHosts: readonly string[];
    readonly clientId: string;
    readonly clientSecret?: string;
    readonly refreshToken: string;
  },
): Promise<OAuthTokenResponse> {
  const cleanRefresh = params.refreshToken.trim();
  if (!cleanRefresh) {
    throw new Error('refreshToken is required');
  }
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: params.clientId,
    refresh_token: cleanRefresh,
  });
  const cleanSecret = params.clientSecret?.trim();
  if (cleanSecret) {
    body.set('client_secret', cleanSecret);
  }
  return postTokenRequest(fetchFn, params.tokenUrl, params.allowedHosts, body);
}
