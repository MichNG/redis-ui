import { Injectable, Logger } from '@nestjs/common';
import { URLSearchParams } from 'url';
import {
  COOKIE_NAME_DEFAULT,
  DEFAULT_CLOCK_TOLERANCE_SEC,
  OidcResolvedConfig,
  TXN_COOKIE_NAME_DEFAULT,
  isOidcMode,
  resolveOidcConfig,
} from 'src/modules/auth/oidc/oidc.config';
import {
  OidcSession,
  OidcSessionStore,
} from 'src/modules/auth/oidc/session.store';
import {
  base64UrlEncode,
  httpRequest,
  randomUrlSafe,
  sha256Base64Url,
  signValue,
  verifyIdToken,
  verifySignedValue,
} from 'src/modules/auth/oidc/jwt.util';
import { Principal } from 'src/modules/rbac/models/rbac.models';

export interface AuthorizationRequest {
  url: string;
  txnCookie: string;
}

export interface TransactionState {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  createdAt: number;
}

const TXN_TTL_MS = 10 * 60 * 1000;

@Injectable()
export class OidcService {
  private readonly logger = new Logger('OidcService');

  private readonly config: OidcResolvedConfig;

  constructor(private readonly sessionStore: OidcSessionStore) {
    // Resolved once at construction. In single-user mode the flow is never
    // entered, so an inert placeholder keeps the DI graph (and this class)
    // usable without requiring OIDC secrets to be present.
    this.config = isOidcMode()
      ? resolveOidcConfig()
      : ({
          issuer: '',
          authorizationEndpoint: '',
          tokenEndpoint: '',
          jwksUri: '',
          clientId: '',
          audiences: [],
          clientSecret: '',
          redirectUri: '',
          scopes: [],
          groupsClaim: 'groups',
          groupsSource: 'id_token',
          allowHTTP: true,
          clockToleranceSec: DEFAULT_CLOCK_TOLERANCE_SEC,
          sessionSecret: 'unused-in-single-user-mode',
          sessionTtlSec: 0,
          cookieName: COOKIE_NAME_DEFAULT,
          txnCookieName: TXN_COOKIE_NAME_DEFAULT,
        } as OidcResolvedConfig);
  }

  public get settings(): OidcResolvedConfig {
    return this.config;
  }

  /** True when the IdP is served over https, which decides `Secure` on the cookie. */
  public get isSecureTransport(): boolean {
    return this.config.redirectUri.startsWith('https://');
  }

  // ------------------------------------------------------------- login leg

  /**
   * Builds the authorization request and the matching transaction cookie.
   *
   * `state` defends the callback against CSRF, `nonce` binds the ID token to
   * this request, and PKCE binds the code to the client that started the flow.
   */
  public buildAuthorizationRequest(returnTo = '/'): AuthorizationRequest {
    const state = randomUrlSafe(24);
    const nonce = randomUrlSafe(24);
    const codeVerifier = randomUrlSafe(48);
    const codeChallenge = sha256Base64Url(codeVerifier);

    const transaction: TransactionState = {
      state,
      nonce,
      codeVerifier,
      returnTo,
      createdAt: Date.now(),
    };

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      scope: this.config.scopes.join(' '),
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });

    const serialized = base64UrlEncode(JSON.stringify(transaction));
    const txnCookie = `${serialized}.${signValue(serialized, this.config.sessionSecret)}`;

    return {
      url: `${this.config.authorizationEndpoint}?${params.toString()}`,
      txnCookie,
    };
  }

  public readTransaction(
    cookieValue: string | undefined,
  ): TransactionState | undefined {
    if (!cookieValue) {
      return undefined;
    }
    const separator = cookieValue.lastIndexOf('.');
    if (separator <= 0) {
      return undefined;
    }
    const payload = cookieValue.slice(0, separator);
    const signature = cookieValue.slice(separator + 1);

    if (!verifySignedValue(payload, signature, this.config.sessionSecret)) {
      this.logger.warn(
        'Rejected an OIDC transaction cookie with an invalid signature',
      );
      return undefined;
    }

    try {
      const transaction = JSON.parse(
        Buffer.from(
          payload.replace(/-/g, '+').replace(/_/g, '/'),
          'base64',
        ).toString('utf8'),
      ) as TransactionState;

      if (Date.now() - transaction.createdAt > TXN_TTL_MS) {
        this.logger.warn('OIDC transaction expired');
        return undefined;
      }

      return transaction;
    } catch {
      return undefined;
    }
  }

  // ---------------------------------------------------------- callback leg

  /**
   * Redeems the authorization code and turns the verified ID token into a
   * server-side session.
   *
   * The access/refresh tokens are kept server-side only so a future API can
   * call Keycloak on the user's behalf; nothing is returned to the browser.
   */
  public async completeAuthorization(
    code: string,
    transaction: TransactionState,
  ): Promise<OidcSession> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.config.redirectUri,
      client_id: this.config.clientId,
      code_verifier: transaction.codeVerifier,
    }).toString();

    const basic = Buffer.from(
      `${this.config.clientId}:${this.config.clientSecret}`,
    ).toString('base64');

    const response = await httpRequest(this.config.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body).toString(),
        Authorization: `Basic ${basic}`,
        Accept: 'application/json',
      },
      body,
      caFile: this.config.tlsCaFile,
      timeoutMs: 15000,
    });

    if (response.status !== 200) {
      // The body may contain a useful OAuth error code; it never contains the
      // client secret, so it is safe to surface in the log.
      throw new Error(
        `Token endpoint rejected the authorization code (HTTP ${response.status}): ${response.body.slice(
          0,
          300,
        )}`,
      );
    }

    const tokens = JSON.parse(response.body) as {
      access_token?: string;
      refresh_token?: string;
      id_token?: string;
      token_type?: string;
    };

    if (!tokens.id_token) {
      throw new Error('Token response did not include an id_token');
    }

    const claims = await verifyIdToken(tokens.id_token, {
      jwksUri: this.config.jwksUri,
      issuer: this.config.issuer,
      audience: this.config.audiences,
      nonce: transaction.nonce,
      clockToleranceSec: this.config.clockToleranceSec,
      caFile: this.config.tlsCaFile,
    });

    // Feature Form reads group names from the ID token or, optionally, from the
    // UserInfo endpoint (`auth.interactive.groups.source`). Merge UserInfo over
    // the ID-token claims when configured, after proving both refer to the same
    // subject.
    let principalClaims: Record<string, unknown> = claims as Record<
      string,
      unknown
    >;
    if (
      this.config.groupsSource === 'userinfo' &&
      this.config.userinfoEndpoint
    ) {
      const userInfo = await this.fetchUserInfo(tokens.access_token);
      if (
        userInfo.sub !== undefined &&
        String(userInfo.sub) !== String(claims.sub)
      ) {
        throw new Error('UserInfo subject does not match the ID token subject');
      }
      principalClaims = { ...principalClaims, ...userInfo };
    }

    const groups = this.extractGroups(principalClaims);

    return this.sessionStore.create({
      userId: String(claims.sub),
      username: String(
        claims.preferred_username ?? claims.email ?? claims.sub ?? 'unknown',
      ),
      groups,
      claims: principalClaims,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      idToken: tokens.id_token,
    });
  }

  /** Calls the IdP UserInfo endpoint with the access token from the code exchange. */
  private async fetchUserInfo(
    accessToken?: string,
  ): Promise<Record<string, unknown>> {
    if (!accessToken) {
      throw new Error('No access token available for the UserInfo request');
    }
    const response = await httpRequest(this.config.userinfoEndpoint as string, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      caFile: this.config.tlsCaFile,
      timeoutMs: 15000,
    });
    if (response.status !== 200) {
      throw new Error(
        `UserInfo endpoint returned HTTP ${response.status}: ${response.body.slice(0, 200)}`,
      );
    }
    return JSON.parse(response.body) as Record<string, unknown>;
  }

  /**
   * Reads the configured groups claim.
   *
   * Handles the three shapes Keycloak can produce: an array, a JSON array
   * string, or a delimited string (some mappers flatten to a single value).
   */
  public extractGroups(claims: Record<string, unknown>): string[] {
    const raw = claims?.[this.config.groupsClaim];
    if (raw === undefined || raw === null) {
      return [];
    }
    if (Array.isArray(raw)) {
      return raw.map((value) => String(value));
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          return Array.isArray(parsed)
            ? parsed.map((value) => String(value))
            : [trimmed];
        } catch {
          /* fall through to delimiter splitting */
        }
      }
      return trimmed
        .split(/[,\s]+/)
        .map((value) => value.trim())
        .filter(Boolean);
    }
    return [];
  }

  public toPrincipal(session: OidcSession): Principal {
    return {
      username: session.username,
      groups: session.groups,
      claims: session.claims,
    };
  }

  // ---------------------------------------------------------------- logout

  /** RP-initiated logout: ends the session at the IdP too, not just locally. */
  public buildLogoutUrl(session?: OidcSession): string | undefined {
    if (!this.config.endSessionEndpoint) {
      return undefined;
    }

    const params = new URLSearchParams();
    if (session?.idToken) {
      params.set('id_token_hint', session.idToken);
    }
    if (this.config.postLogoutRedirectUri) {
      params.set('post_logout_redirect_uri', this.config.postLogoutRedirectUri);
    }

    const query = params.toString();
    return query
      ? `${this.config.endSessionEndpoint}?${query}`
      : this.config.endSessionEndpoint;
  }
}
