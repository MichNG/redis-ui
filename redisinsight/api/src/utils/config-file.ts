import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { load as parseYaml } from 'js-yaml';
import { substituteEnvVars } from './env-substitution';

/**
 * Authentication YAML configuration file support.
 *
 * Redis Feature Form configures authentication through a YAML `auth:` block
 * with a well-known set of keys (`deploymentID`, `interactive`, `oidcIssuerURL`,
 * `oidcCLIClientID`, `oidcCLIScopes`, `resourceServer`, `machineAuthEnabled`,
 * `bootstrapGlobalAdmins`, …). redis-ui accepts the same vocabulary in a
 * dedicated auth file:
 *
 *   RI_AUTH_CONFIG_FILE=/config/auth.yaml
 *
 * The loader maps the Feature-Form-style keys onto the internal authentication
 * configuration (`config.auth.oidc.*`, `config.auth.*`), so the OIDC service
 * keeps working unchanged. The RBAC policy lives in its own file
 * (`RI_RBAC_CONFIG_FILE`) and is owned by the RBAC service.
 *
 * Per-field environment variables remain supported and act as defaults; values
 * present in the file win.
 *
 * Anything RedisInsight needs that Feature Form does not have — explicit
 * split-horizon endpoints and the session cookie — lives in clearly marked
 * extension blocks (`auth.oidcEndpoints`, `auth.session`) under `auth:`.
 */

const logger = new Logger('AuthConfigFile');

export interface FeatureFormAdminEntry {
  principalType: 'user' | 'group' | 'service_account';
  principalID: string;
}

export interface YamlAuth {
  deploymentID?: string;
  interactive?: {
    enabled?: boolean;
    clientIDs?: string[];
    groups?: { source?: 'id_token' | 'userinfo'; claim?: string };
  };
  oidcIssuerURL?: string;
  oidcCLIClientID?: string;
  oidcCLIScopes?: string;
  oidcCLILoginMethods?: string;
  oidcCLIRedirectURI?: string;
  allowHTTP?: boolean;
  resourceServer?: Record<string, unknown>;
  machineAuthEnabled?: boolean;
  machineAudience?: string;
  bootstrapGlobalAdmins?: FeatureFormAdminEntry[];
  bootstrapMachineCredentials?: Array<Record<string, unknown>>;
  /** RedisInsight extension: split-horizon endpoints. */
  oidcEndpoints?: {
    authorizationEndpoint?: string;
    tokenEndpoint?: string;
    jwksUri?: string;
    endSessionEndpoint?: string;
    userinfoEndpoint?: string;
    postLogoutRedirectUri?: string;
    redirectUri?: string;
    tlsCaFile?: string;
  };
  /** RedisInsight extension: OIDC confidential client secret. */
  clientSecret?: string;
  postLogoutRedirectUri?: string;
  tlsCaFile?: string;
  clockToleranceSec?: number;
  cacheTTLSeconds?: number;
  cacheMaxEntries?: number;
  /** RedisInsight extension: session cookie. */
  session?: {
    secret?: string;
    ttlSeconds?: number;
    cookieName?: string;
    txnCookieName?: string;
  };
}

export interface YamlAuthFile {
  auth?: YamlAuth;
}

const readYamlFile = (path: string): unknown => {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(
      `Authentication configuration file "${path}" could not be read: ${
        (error as Error).message
      }`,
    );
  }

  // Expand `${...}` placeholders against the environment before parsing, so a
  // deployed auth file can reference secrets/URLs supplied at runtime.
  let expanded: string;
  try {
    expanded = substituteEnvVars(text, { source: path });
  } catch (error) {
    throw new Error(
      `Authentication configuration file "${path}" references an unresolved environment variable: ${
        (error as Error).message
      }`,
    );
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(expanded);
  } catch (error) {
    throw new Error(
      `Authentication configuration file "${path}" is not valid YAML: ${
        (error as Error).message
      }`,
    );
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error(
      `Authentication configuration file "${path}" must contain a YAML mapping`,
    );
  }

  return parsed;
};

const mapAuth = (config: any, auth: YamlAuth = {}): void => {
  const target = config.auth;
  const oidc = target.oidc ?? (target.oidc = {});

  // Feature Form: auth.interactive.enabled toggles paired OIDC sign-in.
  if (auth.interactive?.enabled !== undefined) {
    target.mode = auth.interactive.enabled ? 'oidc' : 'single-user';
  }

  if (auth.oidcIssuerURL) {
    oidc.issuer = auth.oidcIssuerURL;
  }
  if (auth.oidcCLIClientID) {
    oidc.clientId = auth.oidcCLIClientID;
  }
  if (auth.clientSecret) {
    oidc.clientSecret = auth.clientSecret;
  }

  // auth.interactive.clientIDs are the accepted ID-token audiences.
  const clientIDs = auth.interactive?.clientIDs;
  if (Array.isArray(clientIDs) && clientIDs.length) {
    oidc.audiences = clientIDs.map((id) => String(id));
    if (!oidc.clientId) {
      oidc.clientId = oidc.audiences[0];
    }
  }

  if (auth.oidcCLIScopes) {
    oidc.scopes = auth.oidcCLIScopes;
  }
  if (auth.oidcCLIRedirectURI) {
    oidc.redirectUri = auth.oidcCLIRedirectURI;
  }

  // Feature Form: auth.interactive.groups.{source,claim}.
  if (auth.interactive?.groups?.claim) {
    oidc.groupsClaim = auth.interactive.groups.claim;
  }
  if (auth.interactive?.groups?.source) {
    oidc.groupsSource = auth.interactive.groups.source;
  }

  // RedisInsight extension: explicit split-horizon endpoints.
  const endpoints = auth.oidcEndpoints ?? {};
  if (endpoints.authorizationEndpoint) {
    oidc.authorizationEndpoint = endpoints.authorizationEndpoint;
  }
  if (endpoints.tokenEndpoint) {
    oidc.tokenEndpoint = endpoints.tokenEndpoint;
  }
  if (endpoints.jwksUri) {
    oidc.jwksUri = endpoints.jwksUri;
  }
  if (endpoints.endSessionEndpoint) {
    oidc.endSessionEndpoint = endpoints.endSessionEndpoint;
  }
  if (endpoints.userinfoEndpoint) {
    oidc.userinfoEndpoint = endpoints.userinfoEndpoint;
  }
  if (endpoints.redirectUri && !oidc.redirectUri) {
    oidc.redirectUri = endpoints.redirectUri;
  }
  if (endpoints.tlsCaFile) {
    oidc.tlsCaFile = endpoints.tlsCaFile;
  }
  if (auth.postLogoutRedirectUri ?? endpoints.postLogoutRedirectUri) {
    oidc.postLogoutRedirectUri =
      auth.postLogoutRedirectUri ?? endpoints.postLogoutRedirectUri;
  }
  if (auth.tlsCaFile) {
    oidc.tlsCaFile = auth.tlsCaFile;
  }
  if (auth.clockToleranceSec !== undefined) {
    oidc.clockToleranceSec = auth.clockToleranceSec;
  }

  if (auth.allowHTTP !== undefined) {
    target.allowHTTP = auth.allowHTTP === true;
  }
  if (auth.deploymentID) {
    target.deploymentID = auth.deploymentID;
  }
  if (auth.cacheTTLSeconds !== undefined) {
    target.cacheTTLSeconds = auth.cacheTTLSeconds;
  }
  if (auth.cacheMaxEntries !== undefined) {
    target.cacheMaxEntries = auth.cacheMaxEntries;
  }
  // Accepted for configuration parity; machine credentials are not enforced by
  // this fork.
  if (auth.machineAuthEnabled !== undefined) {
    target.machineAuthEnabled = auth.machineAuthEnabled === true;
  }
  if (auth.machineAudience) {
    target.machineAudience = auth.machineAudience;
  }
  if (auth.resourceServer !== undefined) {
    target.resourceServer = auth.resourceServer;
  }

  // The RBAC service consumes this to seed the built-in `global_admin` role.
  if (auth.bootstrapGlobalAdmins !== undefined) {
    target.bootstrapGlobalAdmins = auth.bootstrapGlobalAdmins;
  }

  // RedisInsight extension: session cookie.
  const session = auth.session ?? {};
  if (session.secret) {
    target.sessionSecret = session.secret;
  }
  if (session.ttlSeconds !== undefined) {
    target.sessionTtlSec = session.ttlSeconds;
  }
  if (session.cookieName) {
    target.cookieName = session.cookieName;
  }
  if (session.txnCookieName) {
    target.txnCookieName = session.txnCookieName;
  }
};

/**
 * Loads the authentication YAML file (when `RI_AUTH_CONFIG_FILE` is set) and
 * folds it into the already-merged configuration object. No-op when unset.
 *
 * The file may use a top-level `auth:` block (Feature-Form-style) or list the
 * auth keys directly at the root; both are accepted.
 */
export const applyAuthConfigFile = (config: any): void => {
  const path = process.env.RI_AUTH_CONFIG_FILE || config?.auth?.configFile;
  if (!path) {
    return;
  }

  const doc = readYamlFile(path) as YamlAuthFile & YamlAuth;
  const auth = (doc.auth ?? doc) as YamlAuth;
  mapAuth(config, auth);

  logger.log(`Loaded authentication configuration file "${path}"`);
};
