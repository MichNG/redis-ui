/**
 * tests/lib/stand.mjs
 *
 * Shared knowledge about the integration stand: URLs, users, the Sentinel
 * databases that must exist, and helpers to log in / find / (idempotently)
 * create them.
 *
 * Kept in one place so the integration matrix and the chaos scenarios agree on
 * exactly what "the stand" means.
 *
 * Node 24+, ESM, zero npm dependencies.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { env, waitFor } from './util.mjs';
import { createClient } from './http.mjs';
import { login, loginAs } from './keycloak-login.mjs';

// ---------------------------------------------------------------------------
// configuration
// ---------------------------------------------------------------------------

/** CA used by the Sentinel-TLS clusters (mounted at /certs/ca.crt in-network). */
export const DEFAULT_CA_FILE = fileURLToPath(
  new URL('../../stand/certs/ca.crt', import.meta.url),
);

export const CONFIG = {
  riUrl: env('RI_URL', 'http://localhost:5540'),
  kcUrl: env('KC_URL', 'http://localhost:8180'),
  realm: env('RI_REALM', 'redis-ui'),
  ropcClientId: env('RI_ROPC_CLIENT_ID', 'loadtest'),
  ropcClientSecret: env('RI_ROPC_CLIENT_SECRET', 'loadtest-secret'),
  caFile: env('RI_CA_FILE', DEFAULT_CA_FILE),
  toxiproxyUrl: env('TOXIPROXY_URL', 'http://localhost:8474'),
  redisPassword: env('RI_SENTINEL_PASSWORD', 'redispw'),
};

/** Name of the stand CA certificate stored in RedisInsight (must be unique). */
export const CA_CERT_NAME = env('RI_CA_CERT_NAME', 'redis-ui-ca');

export const USERS = Object.freeze({
  alice: { password: 'alice123', roles: ['platform-admin'] },
  bob: { password: 'bob123', roles: ['viewer'] },
  carol: { password: 'carol123', roles: ['operator'] },
  dave: { password: 'dave123', roles: ['alpha-admin', 'beta-readonly'] },
  erin: { password: 'erin123', roles: [] },
});

export const ALL_USERNAMES = Object.keys(USERS);

/**
 * Sentinel masters that the matrix registers.
 *
 * The database NAME RedisInsight stores is the `alias` (see
 * RedisSentinelService.createSentinelDatabases), which is what RBAC scopes in
 * stand/ri/rbac.json match on ("sentinel-alpha" / "sentinel-beta").
 */
export const SENTINEL_DATABASES = Object.freeze([
  {
    key: 'alpha',
    alias: 'sentinel-alpha',
    masterGroup: 'alpha',
    host: env('RI_ALPHA_SENTINEL_HOST', 'redis-a-sentinel-1'),
    port: Number(env('RI_ALPHA_SENTINEL_PORT', '26379')),
  },
  {
    key: 'beta',
    alias: 'sentinel-beta',
    masterGroup: 'beta',
    host: env('RI_BETA_SENTINEL_HOST', 'redis-b-sentinel-1'),
    port: Number(env('RI_BETA_SENTINEL_PORT', '26379')),
  },
]);

// ---------------------------------------------------------------------------
// certificate + request bodies
// ---------------------------------------------------------------------------

let caPemCache = null;

export function readCaPem() {
  if (caPemCache === null) {
    caPemCache = readFileSync(CONFIG.caFile, 'utf8');
  }
  return caPemCache;
}

/**
 * The exact body the contract specifies for POST /api/redis-sentinel/databases.
 *
 * `caCert` is polymorphic: sending `{name, certificate}` creates the certificate
 * entity, while `{id}` references an existing one. The certificate `name` is
 * UNIQUE, so the second cluster must reference the first cluster's certificate
 * rather than re-creating it. Pass `caCertRef` to use the reference form.
 *
 * `def.verifyServerCert` defaults to `true` (the contract); a chaos instance
 * fronted by Toxiproxy — whose hostname is not in the sentinel certificate —
 * sets it to `false` so the injected-latency path can actually connect.
 */
export function sentinelCreateBody(def, caCertRef) {
  const body = {
    host: def.host,
    port: def.port,
    tls: true,
    verifyServerCert: def.verifyServerCert ?? true,
    caCert: caCertRef ?? { name: CA_CERT_NAME, certificate: readCaPem() },
    password: CONFIG.redisPassword,
    masters: [
      {
        alias: def.alias,
        name: def.masterGroup,
        password: CONFIG.redisPassword,
      },
    ],
  };
  if (def.tlsServername) body.tlsServername = def.tlsServername;
  return body;
}

/**
 * Resolves the stand CA certificate to the `{id}` reference form if it already
 * exists, so seeding is idempotent across clusters and across runs.
 */
export async function resolveCaCertRef(client) {
  const res = await client.get('/api/certificates/ca');
  const list = Array.isArray(res.json)
    ? res.json
    : res.json?.certificates ?? [];
  const existing = list.find((cert) => cert?.name === CA_CERT_NAME);
  return existing ? { id: existing.id } : undefined;
}

// ---------------------------------------------------------------------------
// response helpers
// ---------------------------------------------------------------------------

/** `GET /api/databases` returns a bare array; tolerate a wrapped shape too. */
export function asDatabaseList(json) {
  if (Array.isArray(json)) return json;
  if (Array.isArray(json?.databases)) return json.databases;
  return [];
}

export function listDatabases(client) {
  return client
    .get('/api/databases')
    .then((res) => ({ res, databases: asDatabaseList(res.json) }));
}

/** Exact name match first, then a tolerant substring match. */
export function findDatabase(databases, name) {
  const exact = databases.find((db) => db?.name === name);
  if (exact) return exact;
  return databases.find((db) => String(db?.name ?? '').includes(name));
}

export function connectDatabase(client, id) {
  return client.get(`/api/databases/${encodeURIComponent(id)}/connect`);
}

// ---------------------------------------------------------------------------
// sessions + seed data
// ---------------------------------------------------------------------------

export function isReachable(client, path = '/api/health') {
  return client
    .get(path)
    .then((res) => res.status === 200)
    .catch(() => false);
}

/**
 * Log in as `username` through the real browser flow, returning the client.
 * A thin re-export so callers only import from one module.
 */
export { login, loginAs };

/**
 * Idempotently ensure both Sentinel databases exist (login as alice).
 *
 * Detects existing instances by name and reuses them, so running the integration
 * matrix twice does not fail with "already exists".
 *
 * @returns {Promise<{client: any, alpha: object, beta: object}>}
 */
export async function ensureSentinelDatabases({ username = 'alice', log = console.log } = {}) {
  const client = await loginAs(CONFIG.riUrl, username, USERS[username].password);

  let { databases } = await listDatabases(client);
  const found = {};

  for (const def of SENTINEL_DATABASES) {
    let existing = findDatabase(databases, def.alias);
    if (existing) {
      log(`[seed] reuse existing database ${existing.name} (id=${existing.id})`);
      found[def.key] = existing;
      continue;
    }

    log(`[seed] creating Sentinel database ${def.alias} (${def.host}:${def.port}, master=${def.masterGroup})`);
    const caCertRef = await resolveCaCertRef(client);
    const res = await client.post('/api/redis-sentinel/databases', {
      body: sentinelCreateBody(def, caCertRef),
    });
    if (![200, 201].includes(res.status)) {
      throw new Error(
        `[seed] POST /api/redis-sentinel/databases for ${def.alias} failed: ` +
          `HTTP ${res.status}. body=${JSON.stringify(res.json ?? res.body).slice(0, 400)}`,
      );
    }

    const results = Array.isArray(res.json) ? res.json : [];
    const success = results.find(
      (entry) => entry?.status === 'success' || entry?.status === 'Success',
    );
    if (!success) {
      const failure = results.find((entry) => entry?.name === def.masterGroup) ?? results[0];
      // A pre-existing instance can surface here if the list raced; re-check below.
      const message = JSON.stringify(failure ?? {}).slice(0, 300);
      log(`[seed] create response for ${def.alias}: ${message}`);
    }

    ({ databases } = await listDatabases(client));
    existing = findDatabase(databases, def.alias);
    if (!existing) {
      throw new Error(
        `[seed] database "${def.alias}" is still not visible after creation. ` +
          `Last create response: ${JSON.stringify(res.json ?? res.body).slice(0, 400)}`,
      );
    }
    found[def.key] = existing;
  }

  return { client, alpha: found.alpha, beta: found.beta };
}

/** Wait until a database with `name` is visible in the (alice) list. */
export async function waitForDatabase(client, name, opts = {}) {
  return waitFor(
    async () => findDatabase((await listDatabases(client)).databases, name),
    { description: `database "${name}" to appear in GET /api/databases`, ...opts },
  );
}

export { createClient };
