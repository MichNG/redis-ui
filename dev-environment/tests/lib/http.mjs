/**
 * tests/lib/http.mjs
 *
 * A tiny cookie-jar HTTP client built on Node's global `fetch`.
 *
 * Why not `fetch` directly? Three integration-test needs:
 *   1. `redirect: 'manual'` so we can OBSERVE 302s (OIDC flow, logout, login).
 *   2. A persistent cookie jar shared across calls, so the OIDC transaction
 *      cookie and the `ri_session` cookie survive step-to-step.
 *   3. A predictable `{status, headers, body, json}` response shape.
 *
 * Node 24+, ESM, zero npm dependencies.
 */

const DEFAULT_TIMEOUT_MS = Number(process.env.RI_HTTP_TIMEOUT_MS ?? 20_000);

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

// ---------------------------------------------------------------------------
// cookie jar
// ---------------------------------------------------------------------------

/**
 * Minimal cookie jar. Deliberately ignores `Domain` and `Path`: the harness
 * talks to a single origin pair (RedisInsight + Keycloak on localhost), so the
 * only thing that must work is name/value persistence plus deletion.
 */
export class CookieJar {
  #store = new Map();

  /** Parse one `Set-Cookie` header value into the jar. */
  set(cookieString) {
    if (!cookieString) return;
    const [pair, ...attrs] = cookieString.split(';');
    const eq = pair.indexOf('=');
    if (eq < 0) return;

    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name) return;

    let expired = false;
    for (const attr of attrs) {
      const [rawKey, rawValue = ''] = attr.split('=');
      const key = rawKey.trim().toLowerCase();
      if (key === 'max-age' && Number(rawValue.trim()) <= 0) expired = true;
      if (key === 'expires') {
        const when = Date.parse(rawValue.trim());
        if (!Number.isNaN(when) && when <= Date.now()) expired = true;
      }
    }

    if (expired || value === '') this.#store.delete(name);
    else this.#store.set(name, value);
  }

  /** Capture every `Set-Cookie` from a fetch Response. */
  capture(response) {
    const setCookies =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [];
    for (const cookie of setCookies) this.set(cookie);
    return setCookies;
  }

  get(name) {
    return this.#store.get(name);
  }

  has(name) {
    return this.#store.has(name);
  }

  delete(name) {
    this.#store.delete(name);
  }

  clear() {
    this.#store.clear();
  }

  entries() {
    return [...this.#store.entries()];
  }

  /** `name=value; name2=value2` or `undefined` when empty. */
  header() {
    if (!this.#store.size) return undefined;
    return [...this.#store.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

// ---------------------------------------------------------------------------
// response helpers
// ---------------------------------------------------------------------------

function buildHeaders(original) {
  const headers = {};
  for (const [key, value] of original.entries()) {
    const lower = key.toLowerCase();
    if (lower === 'set-cookie') continue;
    headers[lower] = headers[lower] ? `${headers[lower]}, ${value}` : value;
  }
  headers['set-cookie'] =
    typeof original.getSetCookie === 'function' ? original.getSetCookie() : [];
  if (!headers.location) headers.location = null;

  Object.defineProperty(headers, 'get', {
    enumerable: false,
    value: (name) => {
      const lower = String(name).toLowerCase();
      const value = headers[lower];
      return Array.isArray(value) ? value[0] ?? null : value ?? null;
    },
  });
  return headers;
}

const maybeJson = (text) => {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

// ---------------------------------------------------------------------------
// client
// ---------------------------------------------------------------------------

/**
 * Create a cookie-jar HTTP client.
 *
 * @param {string} baseUrl e.g. `http://localhost:5540`
 * @param {{timeoutMs?: number, headers?: Record<string,string>, cookieJar?: CookieJar}} [opts]
 */
export function createClient(baseUrl, opts = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, headers: defaultHeaders = {} } = opts;
  const jar = opts.cookieJar ?? new CookieJar();
  /** History of every hop, useful when debugging redirect chains. */
  const log = [];

  const absolute = (path) =>
    /^https?:\/\//i.test(path) ? path : new URL(path, baseUrl).toString();

  async function fetchOnce(method, url, options) {
    const headers = { ...defaultHeaders, ...(options.headers ?? {}) };
    let payload;

    if (options.form !== undefined) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(options.form)) {
        if (value !== undefined && value !== null) params.append(key, String(value));
      }
      payload = params.toString();
      if (!headers['content-type']) {
        headers['content-type'] = 'application/x-www-form-urlencoded';
      }
    } else if (options.body !== undefined && options.body !== null) {
      if (typeof options.body === 'string' || options.body instanceof Uint8Array) {
        payload = options.body;
      } else {
        payload = JSON.stringify(options.body);
        if (!headers['content-type']) headers['content-type'] = 'application/json';
      }
    }

    const cookie = jar.header();
    if (cookie) headers.cookie = cookie;

    const response = await fetch(url, {
      method,
      headers,
      body: payload,
      redirect: 'manual', // never let fetch swallow the 302s we assert on
      signal: AbortSignal.timeout(options.timeoutMs ?? timeoutMs),
    });

    jar.capture(response);

    const text = await response.text();
    const result = {
      status: response.status,
      statusText: response.statusText,
      url,
      headers: buildHeaders(response.headers),
      body: text,
      json: maybeJson(text),
      ok: response.status >= 200 && response.status < 300,
    };
    log.push({ method, url, status: result.status });
    return result;
  }

  async function request(method, path, options = {}) {
    const {
      followRedirects = false,
      maxRedirects = 10,
      timeoutMs: callTimeout,
    } = options;

    let url = absolute(path);
    let currentMethod = method;
    let currentOptions = options;
    const redirects = [];

    // eslint-disable-next-line no-constant-condition
    for (;;) {
      const response = await fetchOnce(currentMethod, url, {
        ...currentOptions,
        timeoutMs: callTimeout,
      });

      if (
        !followRedirects ||
        !REDIRECT_STATUS.has(response.status) ||
        !response.headers.location
      ) {
        response.redirects = redirects;
        return response;
      }

      if (redirects.length >= maxRedirects) {
        throw new Error(
          `Too many redirects (${redirects.length}) starting from ${path}; last hop ${url}`,
        );
      }

      const next = new URL(response.headers.location, url).toString();
      redirects.push({ from: url, to: next, status: response.status });

      // Browser semantics: 303 (and 301/302 on POST) downgrade to GET.
      if (response.status === 303 || currentMethod === 'POST') {
        currentMethod = 'GET';
        currentOptions = { headers: options.headers };
      }
      url = next;
    }
  }

  return {
    baseUrl,
    jar,
    log,
    request,
    get: (path, options) => request('GET', path, options),
    post: (path, options) => request('POST', path, options),
    put: (path, options) => request('PUT', path, options),
    patch: (path, options) => request('PATCH', path, options),
    del: (path, options) => request('DELETE', path, options),
    close() {
      jar.clear();
    },
  };
}

export default createClient;
