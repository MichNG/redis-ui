#!/usr/bin/env node
/**
 * tests/chaos/run.mjs
 *
 * Chaos scenarios for the stand. Select one (or all) by CLI argument:
 *
 *   node tests/chaos/run.mjs [keycloak-down|sentinel-failover|sentinel-partial-outage|sentinel-latency|rbac-under-load|all]
 *
 * Scenarios use `docker stop/start` and the Toxiproxy HTTP API only; they never
 * start the stand. Every scenario restarts what it stopped and removes what it
 * injected in a `finally` block, so a failure cannot leave the stand broken.
 *
 * Env:
 *   RI_URL, KC_URL, TOXIPROXY_URL
 *   CONNECT_TIMEOUT_MS              request timeout for connect probes (default 20000)
 *   KEYCLOAK_CONTAINER              (default redis-ui-keycloak-1)
 *   ALPHA_SENTINEL_CONTAINERS       csv (default redis-ui-redis-a-sentinel-1,-2-1,-3-1)
 *   CHAOS_WORKERS / CHAOS_BURST_SEC / CHAOS_MAX_ERROR_RATE
 *
 * Exit code is non-zero if any check fails.
 *
 * Node 24+, ESM, zero npm dependencies.
 */

import { execFileSync } from 'node:child_process';
import {
  Checks,
  assert,
  assertStatus,
  env,
  envInt,
  runPool,
  waitFor,
} from '../lib/util.mjs';
import { createClient } from '../lib/http.mjs';
import { loginAs } from '../lib/keycloak-login.mjs';
import {
  CONFIG,
  USERS,
  asDatabaseList,
  connectDatabase,
  ensureSentinelDatabases,
  listDatabases,
  resolveCaCertRef,
  sentinelCreateBody,
} from '../lib/stand.mjs';

const SCENARIOS = [
  'keycloak-down',
  'sentinel-failover',
  'sentinel-partial-outage',
  'sentinel-latency',
  'rbac-under-load',
];

const requested = (process.argv[2] ?? env('CHAOS_SCENARIO', 'all')).toLowerCase();
const CONNECT_TIMEOUT_MS = envInt('CONNECT_TIMEOUT_MS', 20_000);

const KC_CONTAINER = env('KEYCLOAK_CONTAINER', 'redis-ui-keycloak-1');
const ALPHA_SENTINELS = env(
  'ALPHA_SENTINEL_CONTAINERS',
  'redis-ui-redis-a-sentinel-1,redis-ui-redis-a-sentinel-2-1,redis-ui-redis-a-sentinel-3-1',
)
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

const checks = new Checks(`chaos scenarios (${requested})`);
const riClient = () => createClient(CONFIG.riUrl, { timeoutMs: CONNECT_TIMEOUT_MS });

// ---------------------------------------------------------------------------
// docker helpers (execFileSync, per the brief)
// ---------------------------------------------------------------------------

function docker(args) {
  try {
    return execFileSync('docker', args, {
      encoding: 'utf8',
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    const stderr = error?.stderr ? String(error.stderr).trim() : '';
    throw new Error(`docker ${args.join(' ')} failed: ${stderr || error.message}`);
  }
}

const containerRunning = (name) => {
  try {
    return docker(['inspect', '-f', '{{.State.Running}}', name]) === 'true';
  } catch {
    return false;
  }
};

const resolvedNames = new Map();

/**
 * Compose v2 names containers `<project>-<service>-<index>`. The brief refers to
 * `redis-ui-redis-a-sentinel-1`, whose real name is
 * `redis-ui-redis-a-sentinel-1-1`; always try the bare name first, then the
 * index-suffixed spelling. (A naive `endsWith('-1')` test breaks exactly that
 * case, because the service name itself ends in `-1`.)
 */
function resolveContainer(name) {
  if (resolvedNames.has(name)) return resolvedNames.get(name);

  const candidates = [...new Set([name, `${name}-1`])];
  for (const candidate of candidates) {
    try {
      docker(['inspect', '-f', '{{.Name}}', candidate]);
      resolvedNames.set(name, candidate);
      return candidate;
    } catch {
      /* try the next spelling */
    }
  }
  throw new Error(
    `container "${name}" not found (tried: ${candidates.join(', ')}). ` +
      `Is the stand up? Override with KEYCLOAK_CONTAINER / ALPHA_SENTINEL_CONTAINERS.`,
  );
}

async function waitContainerRunning(name, expected, timeoutMs = 90_000) {
  return waitFor(() => containerRunning(name) === expected, {
    timeoutMs,
    intervalMs: 1_000,
    description: `container ${name} to be running=${expected}`,
  });
}

/** `redis-cli --tls ... <args>` against a Sentinel container. */
function sentinelCli(container, args) {
  return docker([
    'exec',
    container,
    'redis-cli',
    '--tls',
    '--cacert',
    '/certs/ca.crt',
    '-a',
    CONFIG.redisPassword,
    '--no-auth-warning',
    '-p',
    '26379',
    ...args,
  ]);
}

async function sentinelMasterAddr(container, masterGroup) {
  const output = sentinelCli(container, ['SENTINEL', 'get-master-addr-by-name', masterGroup]);
  const [host, port] = output.split(/\r?\n/).map((line) => line.trim());
  if (!host || !port) {
    throw new Error(
      `could not read master address for "${masterGroup}" from ${container}: ${JSON.stringify(output)}`,
    );
  }
  return `${host}:${port}`;
}

// ---------------------------------------------------------------------------
// shared setup
// ---------------------------------------------------------------------------

async function bootstrapSeed(label) {
  const log = (line) => checks.note(`[${label}] ${line}`);
  const seeded = await ensureSentinelDatabases({ log });
  return seeded;
}

// ---------------------------------------------------------------------------
// scenario: keycloak-down
// ---------------------------------------------------------------------------

async function scenarioKeycloakDown() {
  const kc = resolveContainer(KC_CONTAINER);
  let seeded = null;

  try {
    await checks.run('keycloak-down: seed + existing alice session', async () => {
      seeded = await bootstrapSeed('keycloak-down');
      const me = await seeded.client.get('/api/auth/me');
      assertStatus(me, 200, 'alice /api/auth/me');
      assert(me.json?.user?.username === 'alice', 'expected an alice session');
      return `alpha=${seeded.alpha.id}`;
    });
    if (!seeded) return;

    const existingClient = seeded.client;

    await checks.run('keycloak-down: docker stop the Keycloak container', async () => {
      docker(['stop', kc]);
      await waitContainerRunning(kc, false);
      return `${kc} stopped`;
    });

    await checks.run('keycloak-down: RedisInsight stays up (GET /api/health -> 200)', async () => {
      const res = await riClient().get('/api/health');
      assertStatus(res, 200, 'GET /api/health while IdP is down');
      return 'status=up';
    });

    await checks.run('keycloak-down: EXISTING session still GET /api/databases -> 200', async () => {
      const res = await existingClient.get('/api/databases');
      assertStatus(res, 200, 'existing session GET /api/databases while IdP is down');
      const names = asDatabaseList(res.json).map((db) => db.name);
      assert(names.includes('sentinel-alpha'), `alpha missing: ${JSON.stringify(names)}`);
      return `instances=${JSON.stringify(names)}`;
    });

    await checks.run('keycloak-down: existing session /api/auth/me still resolves', async () => {
      const res = await existingClient.get('/api/auth/me');
      assertStatus(res, 200, 'existing session /api/auth/me while IdP is down');
      assert(res.json?.user?.username === 'alice', 'existing principal disappeared');
      return 'alice resolved without the IdP';
    });

    await checks.run('keycloak-down: NEW login fails gracefully (no 500, clear error)', async () => {
      const client = riClient();
      const start = await client.get('/api/auth/login?returnTo=/', { followRedirects: false });
      assertStatus(start, 302, 'GET /api/auth/login while IdP is down');
      const authUrl = start.headers.location;
      const state = new URL(authUrl).searchParams.get('state');
      assert(state, `authorization URL has no state: ${authUrl}`);

      // RedisInsight owns the callback; with the IdP down the code exchange
      // must degrade to a redirect, never a 500 or a hang.
      const callback = await client.get(
        `/api/auth/callback?code=chaos-probe&state=${encodeURIComponent(state)}`,
        { followRedirects: false },
      );
      assert(callback.status !== 500, `callback crashed with 500: ${String(callback.body).slice(0, 200)}`);
      assertStatus(callback, 302, 'GET /api/auth/callback while IdP is down');
      const location = callback.headers.location ?? '';
      assert(/authError=/.test(location), `expected a graceful authError redirect, got ${location}`);
      assert(!client.jar.get('ri_session'), 'a session must not be issued while the IdP is down');
      return location;
    });
  } finally {
    try {
      docker(['start', kc]);
      await waitContainerRunning(kc, true);
    } catch (error) {
      checks.note(`cleanup: could not restart ${kc}: ${error.message}`);
    }
  }

  await checks.run('keycloak-down: login works again after Keycloak restart', async () => {
    await waitFor(
      async () => {
        try {
          await loginAs(CONFIG.riUrl, 'alice', USERS.alice.password);
          return true;
        } catch {
          return false;
        }
      },
      {
        timeoutMs: 180_000,
        intervalMs: 2_000,
        description: 'alice to log in again after Keycloak restart',
      },
    );
    return 'new session issued';
  });
}

// ---------------------------------------------------------------------------
// scenario: sentinel-failover
// ---------------------------------------------------------------------------

async function scenarioSentinelFailover() {
  const sentinel = resolveContainer(ALPHA_SENTINELS[0]);
  let seeded = null;
  let before = null;

  await checks.run('sentinel-failover: seed + baseline connect', async () => {
    seeded = await bootstrapSeed('sentinel-failover');
    before = await sentinelMasterAddr(sentinel, 'alpha');
    const res = await connectDatabase(seeded.client, seeded.alpha.id);
    assertStatus(res, 200, 'baseline connect to sentinel-alpha');
    checks.note(`alpha master before failover: ${before}`);
    return `master=${before}`;
  });
  if (!seeded) return;

  await checks.run('sentinel-failover: trigger SENTINEL FAILOVER alpha', async () => {
    const out = sentinelCli(sentinel, ['SENTINEL', 'FAILOVER', 'alpha']);
    assert(!/ERR/i.test(out), `FAILOVER returned ${out}`);
    return out;
  });

  await checks.run('sentinel-failover: master address actually changes', async () => {
    const after = await waitFor(
      async () => {
        const addr = await sentinelMasterAddr(sentinel, 'alpha');
        return addr !== before ? addr : false;
      },
      {
        timeoutMs: 90_000,
        intervalMs: 2_000,
        description: `alpha master to move away from ${before}`,
      },
    );
    checks.note(`alpha master after failover: ${after}`);
    return `before=${before} after=${after}`;
  });

  await checks.run('sentinel-failover: connect still 200 (RBAC/identity unaffected)', async () => {
    const started = Date.now();
    const res = await connectDatabase(seeded.client, seeded.alpha.id);
    assertStatus(res, 200, 'connect to sentinel-alpha after failover');
    return `HTTP 200 in ${Date.now() - started}ms`;
  });

  await checks.run('sentinel-failover: alice still sees both instances (RBAC stable)', async () => {
    const res = await seeded.client.get('/api/databases');
    assertStatus(res, 200, 'alice list after failover');
    const names = asDatabaseList(res.json).map((db) => db.name).sort();
    assert(names.includes('sentinel-alpha'), `alpha missing: ${JSON.stringify(names)}`);
    assert(names.includes('sentinel-beta'), `beta missing: ${JSON.stringify(names)}`);
    return `instances=${JSON.stringify(names)}`;
  });
}

// ---------------------------------------------------------------------------
// scenario: sentinel-partial-outage
// ---------------------------------------------------------------------------

async function scenarioSentinelPartialOutage() {
  let seeded = null;
  const victims = ALPHA_SENTINELS.slice(1, 3).map((name) => {
    try {
      return resolveContainer(name);
    } catch {
      return null;
    }
  }).filter(Boolean);

  await checks.run('sentinel-partial-outage: seed + baseline connect', async () => {
    seeded = await bootstrapSeed('sentinel-partial-outage');
    const res = await connectDatabase(seeded.client, seeded.alpha.id);
    assertStatus(res, 200, 'baseline connect to sentinel-alpha');
    return `alpha=${seeded.alpha.id} victims=${victims.join(',')}`;
  });
  if (!seeded) return;

  try {
    await checks.run('sentinel-partial-outage: stop 2 of 3 alpha sentinels', async () => {
      assert(victims.length === 2, `expected 2 sentinel containers to stop, resolved ${victims.length}`);
      docker(['stop', ...victims]);
      for (const victim of victims) await waitContainerRunning(victim, false);
      return victims.join(', ');
    });

    await checks.run('sentinel-partial-outage: connect still succeeds (or fails cleanly, never hangs)', async () => {
      const started = Date.now();
      let res;
      try {
        res = await connectDatabase(seeded.client, seeded.alpha.id);
      } catch (error) {
        throw new Error(
          `connect hung or aborted after ${Date.now() - started}ms ` +
            `(timeout=${CONNECT_TIMEOUT_MS}ms): ${error.message}`,
        );
      }
      const elapsed = Date.now() - started;
      assert(elapsed < CONNECT_TIMEOUT_MS, `connect took ${elapsed}ms > timeout ${CONNECT_TIMEOUT_MS}ms`);
      assert(
        res.status === 200 || res.status >= 400,
        `unexpected status ${res.status} body=${String(res.body).slice(0, 160)}`,
      );
      if (res.status !== 200) {
        checks.note(`connect returned ${res.status} with only one sentinel up (clean failure, no hang)`);
      }
      return `HTTP ${res.status} in ${elapsed}ms`;
    });
  } finally {
    for (const victim of victims) {
      try {
        docker(['start', victim]);
        await waitContainerRunning(victim, true);
      } catch (error) {
        checks.note(`cleanup: could not restart ${victim}: ${error.message}`);
      }
    }
  }

  await checks.run('sentinel-partial-outage: recovery after sentinels restart -> connect 200', async () => {
    await waitFor(
      async () => {
        try {
          const res = await connectDatabase(seeded.client, seeded.alpha.id);
          return res.status === 200;
        } catch {
          return false;
        }
      },
      { timeoutMs: 90_000, intervalMs: 2_000, description: 'connect to sentinel-alpha to recover' },
    );
    return 'recovered';
  });
}

// ---------------------------------------------------------------------------
// scenario: sentinel-latency
// ---------------------------------------------------------------------------

async function measureConnect(client, databaseId, samples) {
  const results = [];
  for (let i = 0; i < samples; i += 1) {
    const started = Date.now();
    try {
      const res = await connectDatabase(client, databaseId);
      results.push({ status: res.status, ms: Date.now() - started });
    } catch (error) {
      results.push({ status: 'aborted', ms: Date.now() - started, error: error.message });
    }
  }
  return results;
}

const meanMs = (samples) =>
  samples?.length ? samples.reduce((acc, sample) => acc + sample.ms, 0) / samples.length : 0;

const showSamples = (samples) => samples.map((s) => `${s.status}@${Math.round(s.ms)}ms`).join(', ');

async function scenarioSentinelLatency() {
  const toxicName = 'chaos-latency-alpha-s1';
  const toxiproxy = createClient(CONFIG.toxiproxyUrl);
  const proxyName = env('TOXIPROXY_PROXY', 'alpha-s1');

  // Dedicated instances registered THROUGH toxiproxy, so the injected latency
  // is genuinely on the request path. (The contract's `sentinel-alpha` entry
  // points at the direct sentinel hostname and therefore bypasses toxiproxy.)
  //
  // RedisInsight pools Redis clients per database (`RedisClientStorage`), so only
  // the FIRST connect to a fresh instance actually performs sentinel discovery
  // over the wire. The A/B therefore uses two fresh instances and compares their
  // first connects: `-ref` (no toxic) vs `-lat` (toxic active at creation).
  const mkDef = (alias) => ({
    key: alias,
    alias,
    masterGroup: 'alpha',
    host: env('TOXIPROXY_DB_HOST', 'toxiproxy'),
    port: Number(env('TOXIPROXY_DB_PORT', '16379')),
    // The sentinel certificate carries redis-a-sentinel-1, not `toxiproxy`.
    verifyServerCert: false,
  });
  const refDef = mkDef(env('TOXIPROXY_DB_ALIAS_REF', 'sentinel-alpha-toxi-ref'));
  const latDef = mkDef(env('TOXIPROXY_DB_ALIAS', 'sentinel-alpha-toxi'));

  const removeToxic = async () => {
    try {
      await toxiproxy.del(`/proxies/${proxyName}/toxics/${toxicName}`);
    } catch (error) {
      checks.note(`cleanup: could not remove toxic ${toxicName}: ${error.message}`);
    }
  };

  /** Delete every instance with this exact name and poll until it is gone. */
  const removeInstances = async (client, alias) => {
    const { databases } = await listDatabases(client);
    const matches = databases.filter((db) => db.name === alias);
    for (const db of matches) {
      const res = await client.del(`/api/databases/${db.id}`);
      if (![200, 204].includes(res.status)) {
        throw new Error(
          `DELETE ${alias} (${db.id}) -> HTTP ${res.status}: ${String(res.body ?? '').slice(0, 200)}`,
        );
      }
    }
    if (matches.length) {
      await waitFor(
        async () => !(await listDatabases(client)).databases.some((db) => db.name === alias),
        {
          timeoutMs: 15_000,
          intervalMs: 500,
          description: `${alias} to disappear from GET /api/databases`,
        },
      );
    }
    return matches.length;
  };

  /** Register one toxiproxy-fronted Sentinel instance and return its record. */
  const registerInstance = async (client, def) => {
    const caCertRef = await resolveCaCertRef(client);
    const res = await client.post('/api/redis-sentinel/databases', {
      body: sentinelCreateBody(def, caCertRef),
    });
    assertStatus(res, [200, 201], `register ${def.alias}`);
    const results = Array.isArray(res.json) ? res.json : [];
    const failure = results.find(
      (entry) => entry?.status && String(entry.status).toLowerCase() !== 'success',
    );
    if (failure) {
      throw new Error(
        `registration of ${def.alias} was rejected: ${JSON.stringify(failure).slice(0, 320)}`,
      );
    }
    const { databases } = await listDatabases(client);
    const db = databases.find((entry) => entry.name === def.alias);
    assert(
      db,
      `${def.alias} not visible after registration: ${JSON.stringify(databases.map((entry) => entry.name))}`,
    );
    return db;
  };

  await removeToxic(); // start from a clean state

  let seeded = null;
  let refDb = null;
  let latDb = null;
  let directBaseline = null;
  let refBaseline = null;
  let underToxic = null;

  try {
    // ---- session + precondition -----------------------------------------
    await checks.run('sentinel-latency: alice login + pre-warmed session', async () => {
      seeded = await bootstrapSeed('sentinel-latency');
      assert(seeded?.client, 'alice login did not return a session client (bootstrap failed)');
      const me = await seeded.client.get('/api/auth/me');
      assertStatus(me, 200, 'alice GET /api/auth/me');
      assert(
        me.json?.user?.username === 'alice',
        `expected an alice session, got ${JSON.stringify(me.json?.user ?? null)}`,
      );
      const warm = await seeded.client.get('/api/databases');
      assertStatus(warm, 200, 'alice GET /api/databases (pre-warm)');
      return `session=alice jar=[${seeded.client.jar.entries().map(([name]) => name).join(', ')}]`;
    });
    if (!seeded) return;

    await checks.run('sentinel-latency: remove stale toxiproxy instances', async () => {
      const removed =
        (await removeInstances(seeded.client, refDef.alias)) +
        (await removeInstances(seeded.client, latDef.alias));
      return `removed ${removed} stale instance(s)`;
    });

    // ---- baseline on the direct (untouched) sentinel path ---------------
    await checks.run('sentinel-latency: baseline connect via direct sentinel', async () => {
      directBaseline = await measureConnect(seeded.client, seeded.alpha.id, 3);
      const ok = directBaseline.filter((sample) => sample.status === 200).length;
      assert(ok === directBaseline.length, `direct baseline connect failed: ${JSON.stringify(directBaseline)}`);
      return `mean=${Math.round(meanMs(directBaseline))}ms samples=${showSamples(directBaseline)}`;
    });

    // ---- reference: first connect through toxiproxy with NO toxic --------
    await checks.run(
      `sentinel-latency: register toxiproxy reference instance ${refDef.alias} (${refDef.host}:${refDef.port})`,
      async () => {
        refDb = await registerInstance(seeded.client, refDef);
        return `id=${refDb.id}`;
      },
    );
    if (!refDb) {
      checks.note(`cannot continue: reference instance ${refDef.alias} was not registered (see FAIL above)`);
      return;
    }

    await checks.run('sentinel-latency: reference first connect through toxiproxy (no toxic)', async () => {
      refBaseline = await measureConnect(seeded.client, refDb.id, 3);
      for (const sample of refBaseline) {
        assert(
          typeof sample.status === 'number' && sample.status < 400,
          `reference connect failed: ${JSON.stringify(sample)}`,
        );
      }
      return `first=${Math.round(refBaseline[0].ms)}ms mean=${Math.round(meanMs(refBaseline))}ms`;
    });
    if (!refBaseline) {
      checks.note('cannot continue: no clean reference measurement through toxiproxy');
      return;
    }

    // ---- inject the toxic ------------------------------------------------
    await checks.run(`sentinel-latency: add 500ms ±100ms toxic to ${proxyName}`, async () => {
      const res = await toxiproxy.post(`/proxies/${proxyName}/toxics`, {
        body: {
          name: toxicName,
          type: 'latency',
          stream: 'downstream',
          attributes: { latency: 500, jitter: 100 },
        },
      });
      assertStatus(res, [200, 201], `POST /proxies/${proxyName}/toxics`);
      return `toxic=${toxicName} ${JSON.stringify(res.json?.attributes ?? {})}`;
    });

    // ---- a fresh instance whose first connect happens under the toxic ----
    await checks.run(`sentinel-latency: register toxiproxy instance ${latDef.alias} under toxic`, async () => {
      latDb = await registerInstance(seeded.client, latDef);
      return `id=${latDb.id}`;
    });
    if (!latDb) {
      checks.note(`cannot measure injected latency: ${latDef.alias} was not registered (see FAIL above)`);
      return;
    }

    await checks.run('sentinel-latency: connect under injected latency never hangs', async () => {
      underToxic = await measureConnect(seeded.client, latDb.id, 3);
      for (const sample of underToxic) {
        assert(
          sample.ms < CONNECT_TIMEOUT_MS,
          `sample did not complete within ${CONNECT_TIMEOUT_MS}ms: ${JSON.stringify(sample)}`,
        );
        assert(
          typeof sample.status === 'number' && (sample.status === 200 || sample.status >= 400),
          `sample hung/aborted without a clean HTTP response: ${JSON.stringify(sample)}`,
        );
      }
      return `samples=${showSamples(underToxic)}`;
    });
    if (!underToxic) return;

    await checks.run('sentinel-latency: injected latency is observable through toxiproxy', async () => {
      const refFirst = refBaseline[0].ms;
      const latFirst = underToxic[0].ms;
      const elevated = latFirst >= refFirst + 100;
      const cleanFailure = underToxic.some(
        (sample) => typeof sample.status === 'number' && sample.status >= 400,
      );

      checks.note(
        `latency via toxiproxy ${proxyName}: reference first connect=${Math.round(refFirst)}ms ` +
          `(mean ${Math.round(meanMs(refBaseline))}ms); under 500ms±100ms toxic first connect=` +
          `${Math.round(latFirst)}ms (${showSamples(underToxic)}); direct-sentinel reference ` +
          `mean=${Math.round(meanMs(directBaseline))}ms. (Only the first connect per fresh ` +
          `instance traverses the sentinel hop — RedisInsight pools clients afterwards.)`,
      );
      assert(
        elevated || cleanFailure,
        `injected latency was not observable on the toxiproxy path ` +
          `(reference first ${Math.round(refFirst)}ms vs toxic first ${Math.round(latFirst)}ms) ` +
          `and no clean failure occurred`,
      );
      return elevated
        ? `observable: first connect ${Math.round(refFirst)}ms -> ${Math.round(latFirst)}ms`
        : `clean failure within timeout: ${underToxic.map((sample) => sample.status).join(',')}`;
    });
  } finally {
    await removeToxic();

    // Remove both dedicated instances. Cleanup problems are surfaced, not masked.
    await checks.run('sentinel-latency: cleanup — toxiproxy instances removed', async () => {
      if (!seeded?.client) return 'skipped (no alice session)';
      let removed = 0;
      removed += await removeInstances(seeded.client, latDef.alias);
      removed += await removeInstances(seeded.client, refDef.alias);
      const { databases } = await listDatabases(seeded.client);
      const leftovers = databases
        .filter((db) => db.name === latDef.alias || db.name === refDef.alias)
        .map((db) => db.name);
      assert(
        leftovers.length === 0,
        `toxiproxy instances still present (remove manually): ${JSON.stringify(leftovers)}`,
      );
      return `removed ${removed} instance(s)`;
    });

    await checks.run('sentinel-latency: toxic removed (cleanup)', async () => {
      const res = await toxiproxy.get(`/proxies/${proxyName}/toxics`);
      const toxics = Array.isArray(res.json) ? res.json : [];
      const stillThere = toxics.some((toxic) => toxic?.name === toxicName);
      assert(!stillThere, `toxic ${toxicName} still present: ${JSON.stringify(toxics.map((t) => t.name))}`);
      return `toxics=[${toxics.map((t) => t.name).join(', ')}]`;
    });
  }
}

// ---------------------------------------------------------------------------
// scenario: rbac-under-load
// ---------------------------------------------------------------------------

async function scenarioRbacUnderLoad() {
  const kc = resolveContainer(KC_CONTAINER);
  const workers = envInt('CHAOS_WORKERS', 8);
  const burstSec = envInt('CHAOS_BURST_SEC', 3);
  const maxErrorRate = Number(env('CHAOS_MAX_ERROR_RATE', '0.05'));

  let seeded = null;

  try {
    await checks.run('rbac-under-load: seed + pre-warm session', async () => {
      seeded = await bootstrapSeed('rbac-under-load');
      const res = await seeded.client.get('/api/databases');
      assertStatus(res, 200, 'pre-warm GET /api/databases');
      return `workers=${workers} burst=${burstSec}s`;
    });
    if (!seeded) return;

    // Start the burst, then take the IdP down underneath it. Authorization for
    // an existing session must not depend on Keycloak being reachable.
    const burst = runPool({
      workers,
      durationMs: burstSec * 1_000,
      task: async (workerId) => {
        const res =
          workerId % 2 === 0
            ? await seeded.client.get('/api/databases')
            : await seeded.client.get('/api/auth/me');
        if (!(res.status >= 200 && res.status < 300)) {
          throw new Error(`HTTP ${res.status}`);
        }
        return { status: res.status };
      },
    });

    await checks.run('rbac-under-load: stop Keycloak mid-burst', async () => {
      docker(['stop', kc]);
      await waitContainerRunning(kc, false);
      return `${kc} stopped during burst`;
    });

    await checks.run('rbac-under-load: burst completes with bounded error rate', async () => {
      const observations = await burst;
      const errors = observations.filter((entry) => !entry.ok).length;
      const errorRate = observations.length ? errors / observations.length : 1;
      const statusCounts = {};
      for (const entry of observations) {
        const key = entry.ok ? String(entry.status) : `error:${entry.error ?? 'unknown'}`;
        statusCounts[key] = (statusCounts[key] ?? 0) + 1;
      }
      checks.note(
        `rbac-under-load: ${observations.length} requests, ${errors} errors ` +
          `(${(errorRate * 100).toFixed(2)}%), statuses=${JSON.stringify(statusCounts)}`,
      );
      assert(observations.length > 0, 'no requests completed during the burst');
      assert(
        errorRate <= maxErrorRate,
        `error rate ${(errorRate * 100).toFixed(2)}% > ${(maxErrorRate * 100).toFixed(2)}% (IdP outage must not break RBAC)`,
      );
      return `errors=${errors}/${observations.length} (${(errorRate * 100).toFixed(2)}%)`;
    });
  } finally {
    try {
      docker(['start', kc]);
      await waitContainerRunning(kc, true);
    } catch (error) {
      checks.note(`cleanup: could not restart ${kc}: ${error.message}`);
    }

    if (!seeded) return;
    try {
      await waitFor(
        async () => {
          try {
            await loginAs(CONFIG.riUrl, 'alice', USERS.alice.password);
            return true;
          } catch {
            return false;
          }
        },
        { timeoutMs: 180_000, intervalMs: 2_000, description: 'alice login after Keycloak restart' },
      );
    } catch (error) {
      checks.note(`cleanup: login did not recover: ${error.message}`);
    }
  }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function dockerPrecondition() {
  try {
    docker(['version', '--format', '{{.Server.Version}}']);
    return true;
  } catch (error) {
    console.error(`FATAL: Docker is required for chaos scenarios: ${error.message}`);
    console.error('RESULT: FAIL');
    return false;
  }
}

async function main() {
  console.log(
    `chaos: requested=${requested} RI_URL=${CONFIG.riUrl} KC_URL=${CONFIG.kcUrl} ` +
      `toxiproxy=${CONFIG.toxiproxyUrl} connectTimeout=${CONNECT_TIMEOUT_MS}ms`,
  );

  const runnable = requested === 'all' ? SCENARIOS : [requested];
  for (const name of runnable) {
    if (!SCENARIOS.includes(name)) {
      console.error(`FATAL: unknown scenario "${name}"; expected ${SCENARIOS.join(', ')} or all`);
      console.error('RESULT: FAIL');
      process.exit(1);
    }
  }

  if (!(await dockerPrecondition())) process.exit(1);

  try {
    const health = await riClient().get('/api/health');
    assertStatus(health, 200, 'precondition GET /api/health');
  } catch (error) {
    console.error(`FATAL: RedisInsight not reachable at ${CONFIG.riUrl}: ${error.message}`);
    console.error('RESULT: FAIL');
    process.exit(1);
  }

  const impl = {
    'keycloak-down': scenarioKeycloakDown,
    'sentinel-failover': scenarioSentinelFailover,
    'sentinel-partial-outage': scenarioSentinelPartialOutage,
    'sentinel-latency': scenarioSentinelLatency,
    'rbac-under-load': scenarioRbacUnderLoad,
  };

  for (const name of runnable) {
    console.log('');
    console.log(`>>> scenario: ${name}`);
    try {
      await impl[name]();
    } catch (error) {
      await checks.run(`${name}: scenario completed without an unhandled error`, async () => {
        throw error;
      });
    }
  }

  const ok = checks.summary();
  process.exit(ok ? 0 : 1);
}

main().catch((error) => {
  console.error(`FATAL: ${error?.stack ?? error}`);
  console.error('RESULT: FAIL');
  process.exit(1);
});
