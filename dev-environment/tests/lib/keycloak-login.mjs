/**
 * tests/lib/keycloak-login.mjs
 *
 * Performs the REAL OpenID Connect authorization-code + PKCE flow against the
 * browser-facing endpoints of the stand:
 *
 *   browser                       redisinsight API                keycloak
 *      |  GET /api/auth/login  -------->|                            |
 *      |<-- 302 Location: KC /auth ----|                            |
 *      |  GET Keycloak authorization URL --------------------------->|
 *      |<-- 200 login form (id="kc-form-login" action="...") --------|
 *      |  POST username+password to form action ------------------->|
 *      |<-- 302 Location: redirect_uri?code=..&state=.. -----------|
 *      |  GET callback (with txn cookie) -->|                       |
 *      |<-- 302 Location: / + Set-Cookie: ri_session=.. -----------|
 *
 * The point is to exercise the same path a browser would, including the CSRF
 * `state` check and the single-use transaction cookie, rather than shortcutting
 * to a token endpoint.
 *
 * Node 24+, ESM, zero npm dependencies.
 */

import { createClient } from './http.mjs';

// Keycloak renders the login form with `id="kc-form-login"` and the POST target
// in its `action` attribute. Attribute order has changed across versions, so we
// match the whole tag first and then pull `action` out of it.
const LOGIN_FORM_RE = /<form\b[^>]*id=["']kc-form-login["'][^>]*>/i;
const ACTION_RE = /action=["']([^"']+)["']/i;

const RI_SESSION_COOKIE = 'ri_session';

const decodeHtmlAttribute = (value) =>
  value
    .replace(/&amp;/g, '&')
    .replace(/&#x2F;/gi, '/')
    .replace(/&#47;/g, '/')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

const snippet = (text, max = 240) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

function extractLoginFormAction(html, authUrl) {
  const formTag = LOGIN_FORM_RE.exec(html)?.[0];
  if (!formTag) {
    throw new Error(
      `OIDC login form not found: no <form id="kc-form-login"> in the response from ${authUrl}. ` +
        `First bytes: ${snippet(html)}`,
    );
  }
  const action = ACTION_RE.exec(formTag)?.[1];
  if (!action) {
    throw new Error(
      `OIDC login form has no action attribute: ${snippet(formTag)}`,
    );
  }
  return decodeHtmlAttribute(action);
}

/**
 * Full browser-flow login.
 *
 * @param {import('./http.mjs').createClient} client a jar-backed client (its
 *        jar receives the transaction cookie and the session cookie)
 * @param {string} username
 * @param {string} password
 * @param {{returnTo?: string, log?: (msg: string) => void}} [opts]
 * @returns {Promise<string>} the `ri_session` cookie value
 */
export async function login(client, username, password, opts = {}) {
  const { returnTo = '/', log = () => {} } = opts;

  // -- step 1: ask RedisInsight to start the flow -------------------------
  const startPath = `/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
  const start = await client.get(startPath);
  if (start.status !== 302) {
    throw new Error(
      `[login:${username}] step 1 GET ${startPath}: expected 302 redirect to Keycloak, ` +
        `got ${start.status}. body=${snippet(start.body)}`,
    );
  }
  const authUrl = start.headers.location;
  if (!authUrl) {
    throw new Error(
      `[login:${username}] step 1 GET ${startPath}: 302 without a Location header`,
    );
  }
  log(`auth url: ${authUrl}`);

  // -- step 2: fetch the Keycloak login page ------------------------------
  let authPage;
  try {
    authPage = await client.get(authUrl);
  } catch (error) {
    throw new Error(
      `[login:${username}] step 2 GET Keycloak authorization URL failed ` +
        `(${authUrl}): ${error.message}`,
    );
  }
  if (authPage.status !== 200) {
    throw new Error(
      `[login:${username}] step 2 GET Keycloak authorization URL: expected 200 login page, ` +
        `got ${authPage.status} (${authPage.statusText}). body=${snippet(authPage.body)}`,
    );
  }

  const actionUrl = extractLoginFormAction(authPage.body, authUrl);
  const expectedState = new URL(authUrl).searchParams.get('state');
  if (!expectedState) {
    throw new Error(
      `[login:${username}] step 2: authorization URL has no state parameter: ${authUrl}`,
    );
  }
  log(`form action: ${actionUrl}`);

  // -- step 3: submit credentials ----------------------------------------
  let submitted;
  try {
    submitted = await client.post(actionUrl, {
      form: { username, password },
    });
  } catch (error) {
    throw new Error(
      `[login:${username}] step 3 POST Keycloak login form failed: ${error.message}`,
    );
  }
  if (submitted.status !== 302) {
    throw new Error(
      `[login:${username}] step 3 POST credentials: expected 302 back to the callback, ` +
        `got ${submitted.status}. Wrong username/password, or the IdP rejected the form. ` +
        `body=${snippet(submitted.body)}`,
    );
  }

  const callbackUrl = submitted.headers.location;
  if (!callbackUrl) {
    throw new Error(
      `[login:${username}] step 3 POST credentials: 302 without a Location header`,
    );
  }

  const callback = new URL(callbackUrl, client.baseUrl);
  const callbackError = callback.searchParams.get('error');
  if (callbackError) {
    throw new Error(
      `[login:${username}] Keycloak returned an error instead of a code: ` +
        `error=${callbackError} description=${callback.searchParams.get('error_description') ?? ''}`,
    );
  }
  if (!callback.searchParams.get('code')) {
    throw new Error(
      `[login:${username}] step 3: callback URL has no authorization code: ${callbackUrl}`,
    );
  }
  if (callback.searchParams.get('state') !== expectedState) {
    throw new Error(
      `[login:${username}] state mismatch: authorization URL state=${expectedState} but ` +
        `callback state=${callback.searchParams.get('state')} (${callbackUrl})`,
    );
  }
  log(`callback: ${callbackUrl}`);

  // -- step 4: let RedisInsight exchange the code -------------------------
  const final = await client.get(callbackUrl);
  if (final.status !== 302) {
    throw new Error(
      `[login:${username}] step 4 GET callback: expected 302 after code exchange, ` +
        `got ${final.status}. body=${snippet(final.body)}`,
    );
  }
  const finalLocation = final.headers.location ?? '';
  if (/authError=/i.test(finalLocation)) {
    throw new Error(
      `[login:${username}] step 4: RedisInsight rejected the callback: ${finalLocation}. ` +
        `(token exchange, nonce/state or claims validation failed)`,
    );
  }

  const session = client.jar.get(RI_SESSION_COOKIE);
  if (!session) {
    throw new Error(
      `[login:${username}] no ri_session cookie was set by the callback ` +
        `(redirected to ${finalLocation}; set-cookie=${JSON.stringify(
          final.headers['set-cookie'] ?? [],
        )})`,
    );
  }
  log(`session cookie acquired (${session.length} chars)`);
  return session;
}

/**
 * Convenience: build a fresh client, log in, return the client.
 * The client's jar holds `ri_session`, so `client.session === ri_session`.
 *
 * @returns {Promise<ReturnType<typeof createClient> & {session: string, username: string}>}
 */
export async function loginAs(baseUrl, username, password, opts = {}) {
  const client = createClient(baseUrl);
  const session = await login(client, username, password, opts);
  client.session = session;
  client.username = username;
  return client;
}

export { RI_SESSION_COOKIE };
export default login;
