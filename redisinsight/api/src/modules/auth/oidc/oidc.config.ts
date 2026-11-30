import config, { Config } from 'src/utils/config';

export interface OidcResolvedConfig {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  endSessionEndpoint?: string;
  userinfoEndpoint?: string;
  clientId: string;
  /** Accepted ID-token audiences (`auth.interactive.clientIDs`). */
  audiences: string[];
  clientSecret: string;
  redirectUri: string;
  postLogoutRedirectUri?: string;
  scopes: string[];
  groupsClaim: string;
  /** Where group names are read from: the ID token or the UserInfo endpoint. */
  groupsSource: 'id_token' | 'userinfo';
  allowHTTP: boolean;
  tlsCaFile?: string;
  clockToleranceSec: number;
  sessionSecret: string;
  sessionTtlSec: number;
  cookieName: string;
  txnCookieName: string;
}

export const COOKIE_NAME_DEFAULT = 'ri_session';
export const TXN_COOKIE_NAME_DEFAULT = 'ri_oidc_txn';
export const DEFAULT_CLOCK_TOLERANCE_SEC = 60;
export const DEFAULT_SESSION_TTL_SEC = 3600;

export const isOidcMode = (): boolean =>
  (config.get('auth') as Config['auth'])?.mode === 'oidc';

export class OidcConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OidcConfigError';
  }
}

const required = (value: string | undefined, name: string): string => {
  if (!value) {
    throw new OidcConfigError(
      `OIDC authentication is enabled but ${name} is not configured`,
    );
  }
  return value;
};

/**
 * Resolves and validates the OIDC configuration.
 *
 * Fails fast and loudly: a half-configured auth stack must not start, because
 * the failure mode would otherwise be "everyone gets 401" or, far worse, an
 * unprotected API.
 */
export const resolveOidcConfig = (): OidcResolvedConfig => {
  const auth = config.get('auth') as Config['auth'];
  const oidc = auth?.oidc;

  if (!oidc) {
    throw new OidcConfigError(
      'OIDC authentication is enabled but auth.oidc is empty',
    );
  }

  const issuer = required(oidc.issuer, 'RI_OIDC_ISSUER');
  const clientId = required(oidc.clientId, 'RI_OIDC_CLIENT_ID');
  const clientSecret = required(oidc.clientSecret, 'RI_OIDC_CLIENT_SECRET');
  const redirectUri = required(oidc.redirectUri, 'RI_OIDC_REDIRECT_URI');

  const sessionSecret = required(
    auth?.sessionSecret,
    'RI_SESSION_SECRET (required to sign the session cookie)',
  );

  const allowHTTP = auth?.allowHTTP === true;
  // Feature Form rejects a plain-http issuer unless auth.allowHTTP is set.
  if (!allowHTTP && /^http:\/\//i.test(issuer)) {
    throw new OidcConfigError(
      `OIDC issuer "${issuer}" must be an https:// URL (set auth.allowHTTP: true for development only)`,
    );
  }

  const audiences =
    Array.isArray(oidc.audiences) && oidc.audiences.length
      ? oidc.audiences.map((id: string) => String(id))
      : [clientId];

  return {
    issuer,
    authorizationEndpoint: required(
      oidc.authorizationEndpoint,
      'RI_OIDC_AUTHORIZATION_ENDPOINT (or auth.oidcEndpoints.authorizationEndpoint)',
    ),
    tokenEndpoint: required(
      oidc.tokenEndpoint,
      'RI_OIDC_TOKEN_ENDPOINT (or auth.oidcEndpoints.tokenEndpoint)',
    ),
    jwksUri: required(
      oidc.jwksUri,
      'RI_OIDC_JWKS_URI (or auth.oidcEndpoints.jwksUri)',
    ),
    endSessionEndpoint: oidc.endSessionEndpoint,
    userinfoEndpoint: oidc.userinfoEndpoint,
    clientId,
    audiences,
    clientSecret,
    redirectUri,
    postLogoutRedirectUri: oidc.postLogoutRedirectUri,
    scopes: (oidc.scopes ?? 'openid profile email')
      .split(/[\s,]+/)
      .map((scope: string) => scope.trim())
      .filter(Boolean),
    groupsClaim: oidc.groupsClaim || 'groups',
    groupsSource: oidc.groupsSource === 'userinfo' ? 'userinfo' : 'id_token',
    allowHTTP,
    tlsCaFile: oidc.tlsCaFile,
    clockToleranceSec:
      Number(oidc.clockToleranceSec) || DEFAULT_CLOCK_TOLERANCE_SEC,
    sessionSecret,
    sessionTtlSec: Number(auth?.sessionTtlSec) || DEFAULT_SESSION_TTL_SEC,
    cookieName: auth?.cookieName || COOKIE_NAME_DEFAULT,
    txnCookieName: auth?.txnCookieName || TXN_COOKIE_NAME_DEFAULT,
  };
};
