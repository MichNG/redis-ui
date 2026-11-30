import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  verify,
} from 'crypto';
import { readFileSync } from 'fs';
import * as http from 'http';
import * as https from 'https';
import { URL } from 'url';
import { Logger } from '@nestjs/common';

const logger = new Logger('OidcCrypto');

// ------------------------------------------------------------------ base64url

export const base64UrlEncode = (input: Buffer | string): string =>
  Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

export const base64UrlDecode = (input: string): Buffer =>
  Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export const randomUrlSafe = (bytes = 32): string =>
  base64UrlEncode(randomBytes(bytes));

export const sha256Base64Url = (input: string): string =>
  base64UrlEncode(createHash('sha256').update(input).digest());

// --------------------------------------------------------------------- HMAC

export const signValue = (value: string, secret: string): string =>
  base64UrlEncode(createHmac('sha256', secret).update(value).digest());

export const verifySignedValue = (
  value: string,
  signature: string,
  secret: string,
): boolean => {
  const expected = signValue(value, secret);
  if (expected.length !== signature.length) {
    return false;
  }
  // Constant-time comparison; the lengths are equal by construction above.
  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) {
    // eslint-disable-next-line no-bitwise
    mismatch |= expected.charCodeAt(index) ^ signature.charCodeAt(index);
  }
  return mismatch === 0;
};

// ------------------------------------------------------------------- cookies

export interface CookieOptions {
  maxAge?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Lax' | 'Strict' | 'None';
  path?: string;
}

export const serializeCookie = (
  name: string,
  value: string,
  options: CookieOptions = {},
): string => {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path ?? '/'}`);
  if (options.maxAge !== undefined)
    parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  parts.push(`SameSite=${options.sameSite ?? 'Lax'}`);
  return parts.join('; ');
};

export const parseCookies = (cookieHeader?: string): Record<string, string> => {
  if (!cookieHeader) {
    return {};
  }
  return cookieHeader.split(';').reduce<Record<string, string>>((acc, pair) => {
    const index = pair.indexOf('=');
    if (index === -1) {
      return acc;
    }
    const key = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (key) {
      try {
        acc[key] = decodeURIComponent(value);
      } catch {
        acc[key] = value;
      }
    }
    return acc;
  }, {});
};

// ---------------------------------------------------------------- HTTP client

export interface HttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/**
 * Minimal HTTP client built on the `http`/`https` core modules.
 *
 * `fetch` (undici) has no per-request CA option, and the OIDC endpoints of a
 * self-hosted Keycloak are frequently signed by a private CA. Using the core
 * modules lets `RI_OIDC_TLS_CA_FILE` actually take effect, which also makes the
 * stand work without relying on process-wide `NODE_EXTRA_CA_CERTS`.
 */
export const httpRequest = (
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    caFile?: string;
  } = {},
): Promise<HttpResponse> =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const isHttps = target.protocol === 'https:';
    const transport = isHttps ? https : http;

    const requestOptions: https.RequestOptions = {
      method: options.method ?? 'GET',
      hostname: target.hostname,
      port: target.port || (isHttps ? 443 : 80),
      path: `${target.pathname}${target.search}`,
      headers: options.headers,
      timeout: options.timeoutMs ?? 10000,
    };

    if (isHttps && options.caFile) {
      try {
        requestOptions.ca = readFileSync(options.caFile);
      } catch (error) {
        logger.warn(
          `Could not read CA file "${options.caFile}": ${(error as Error).message}`,
        );
      }
    }

    const request = transport.request(requestOptions, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      response.on('end', () =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });

    request.on('timeout', () => {
      request.destroy(new Error(`Request to ${target.host} timed out`));
    });
    request.on('error', reject);

    if (options.body) {
      request.write(options.body);
    }
    request.end();
  });

// ---------------------------------------------------------------------- JWKS

interface JsonWebKey {
  kid?: string;
  kty: string;
  alg?: string;
  use?: string;
  [key: string]: unknown;
}

const jwksCache = new Map<string, { keys: JsonWebKey[]; fetchedAt: number }>();
const JWKS_TTL_MS = 5 * 60 * 1000;

export const clearJwksCacheForTests = (): void => jwksCache.clear();

export const fetchJwks = async (
  jwksUri: string,
  options: { caFile?: string; force?: boolean } = {},
): Promise<JsonWebKey[]> => {
  const cached = jwksCache.get(jwksUri);
  const isFresh = cached && Date.now() - cached.fetchedAt < JWKS_TTL_MS;

  if (cached && isFresh && !options.force) {
    return cached.keys;
  }

  const response = await httpRequest(jwksUri, { caFile: options.caFile });
  if (response.status !== 200) {
    if (cached) {
      logger.warn(
        `JWKS refresh failed (${response.status}); using cached keys`,
      );
      return cached.keys;
    }
    throw new Error(`JWKS endpoint returned ${response.status}`);
  }

  const parsed = JSON.parse(response.body) as { keys?: JsonWebKey[] };
  const keys = parsed.keys ?? [];
  jwksCache.set(jwksUri, { keys, fetchedAt: Date.now() });
  return keys;
};

// ---------------------------------------------------------------- ID token

export interface IdTokenClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat?: number;
  nbf?: number;
  nonce?: string;
  preferred_username?: string;
  email?: string;
  groups?: string[];
  [key: string]: unknown;
}

const ALG_TO_DIGEST: Record<string, string> = {
  RS256: 'RSA-SHA256',
  RS384: 'RSA-SHA384',
  RS512: 'RSA-SHA512',
};

export interface VerifyIdTokenOptions {
  jwksUri: string;
  issuer: string;
  /** A single expected audience or a list of accepted audiences. */
  audience: string | string[];
  nonce?: string;
  clockToleranceSec?: number;
  caFile?: string;
}

/**
 * Verifies an RS256 ID token.
 *
 * Signature first (against JWKS, with one forced refresh on an unknown `kid`),
 * then claims. `alg: none` and HMAC families are rejected outright -- accepting
 * the token's own `alg` header is the classic JWT vulnerability.
 */
const jwksCacheHas = (jwksUri: string, kid?: string): boolean =>
  (jwksCache.get(jwksUri)?.keys ?? []).some((key) => key.kid === kid);

export const verifyIdToken = async (
  token: string,
  options: VerifyIdTokenOptions,
): Promise<IdTokenClaims> => {
  const segments = token.split('.');
  if (segments.length !== 3) {
    throw new Error('Malformed ID token');
  }

  const [headerSegment, payloadSegment, signatureSegment] = segments;
  const header = JSON.parse(
    base64UrlDecode(headerSegment).toString('utf8'),
  ) as {
    alg?: string;
    kid?: string;
    typ?: string;
  };

  const digest = header.alg ? ALG_TO_DIGEST[header.alg] : undefined;
  if (!digest) {
    throw new Error(`Unsupported or missing ID token algorithm: ${header.alg}`);
  }
  if (!header.kid) {
    throw new Error('ID token header is missing "kid"');
  }

  const signedData = Buffer.from(`${headerSegment}.${payloadSegment}`);

  const findKey = async (force: boolean): Promise<JsonWebKey | undefined> => {
    const keys = await fetchJwks(options.jwksUri, {
      caFile: options.caFile,
      force,
    });
    return keys.find((key) => key.kid === header.kid && key.kty === 'RSA');
  };

  let jwk = await findKey(false);
  if (!jwk && !jwksCacheHas(options.jwksUri, header.kid)) {
    // Key rotation: the cached set simply does not contain this kid yet.
    jwk = await findKey(true);
  }
  if (!jwk) {
    throw new Error(`No JWKS key found for kid "${header.kid}"`);
  }

  const publicKey = createPublicKey({ key: jwk as never, format: 'jwk' });
  const valid = verify(
    digest,
    signedData,
    publicKey,
    base64UrlDecode(signatureSegment),
  );
  if (!valid) {
    throw new Error('ID token signature verification failed');
  }

  const claims = JSON.parse(
    base64UrlDecode(payloadSegment).toString('utf8'),
  ) as IdTokenClaims;
  const tolerance = options.clockToleranceSec ?? 60;
  const now = Math.floor(Date.now() / 1000);

  if (claims.iss !== options.issuer) {
    throw new Error(
      `ID token issuer mismatch: expected "${options.issuer}", got "${claims.iss}"`,
    );
  }

  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const expected = Array.isArray(options.audience)
    ? options.audience
    : [options.audience];
  if (!audiences.some((audience) => expected.includes(audience))) {
    throw new Error(
      `ID token audience mismatch: expected one of [${expected.join(
        ',',
      )}], got "${audiences.join(',')}"`,
    );
  }

  if (typeof claims.exp !== 'number' || claims.exp + tolerance < now) {
    throw new Error('ID token is expired');
  }
  if (typeof claims.nbf === 'number' && claims.nbf - tolerance > now) {
    throw new Error('ID token is not yet valid (nbf)');
  }
  if (options.nonce !== undefined && claims.nonce !== options.nonce) {
    throw new Error('ID token nonce mismatch');
  }

  return claims;
};
