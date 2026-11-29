#!/usr/bin/env node
/**
 * tests/load/run.mjs
 *
 * Dependency-free concurrency load generator for the stand.
 *
 *   node tests/load/run.mjs [token|me|databases|mixed]
 *
 * Env:
 *   WORKERS          concurrent workers                 (default 10)
 *   DURATION_SEC     measured phase length in seconds   (default 10)
 *   WARMUP_SEC       warm-up phase length in seconds    (default 2)
 *   TARGET           base URL under test                (default RI_URL / localhost:5540)
 *   RI_URL, KC_URL   endpoint overrides
 *   LOAD_USER        session user for me/databases/mixed (default alice)
 *   MAX_ERROR_RATE   exit non-zero above this ratio     (default 0.05)
 *
 * Output: a human table plus a single machine-readable line:
 *   LOAD_RESULT {"scenario":"...","rps":...,"p95":...,"errorRate":...,...}
 *
 * Node 24+, ESM, zero npm dependencies.
 */

import {
  Checks,
  env,
  envInt,
  latencyStats,
  round,
  runPool,
  waitFor,
} from '../lib/util.mjs';
import { createClient } from '../lib/http.mjs';
import { loginAs } from '../lib/keycloak-login.mjs';
import { CONFIG, USERS, ALL_USERNAMES, isReachable } from '../lib/stand.mjs';

const SCENARIOS = ['token', 'me', 'databases', 'mixed'];

const scenario = (process.argv[2] ?? env('LOAD_SCENARIO', 'mixed')).toLowerCase();
const workers = envInt('WORKERS', 10);
const durationSec = envInt('DURATION_SEC', 10);
const warmupSec = envInt('WARMUP_SEC', 2);
const target = env('TARGET', CONFIG.riUrl);
const loadUser = env('LOAD_USER', 'alice');
const maxErrorRate = Number(env('MAX_ERROR_RATE', '0.05'));

const tokenUsers = env('LOAD_TOKEN_USERS', ALL_USERNAMES.join(','))
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

const checks = new Checks(`load scenario "${scenario}"`);

function fail(message) {
  console.error(`FATAL: ${message}`);
  console.error('RESULT: FAIL');
  process.exit(1);
}

if (!SCENARIOS.includes(scenario)) {
  fail(`unknown scenario "${scenario}"; expected one of ${SCENARIOS.join(', ')}`);
}
if (!(workers > 0)) fail(`WORKERS must be > 0 (got ${workers})`);
if (!(durationSec > 0)) fail(`DURATION_SEC must be > 0 (got ${durationSec})`);

// ---------------------------------------------------------------------------
// request primitives
// ---------------------------------------------------------------------------

const acceptable = (status) => status >= 200 && status < 300;

/** POST the Keycloak ROPC token endpoint for one user. */
async function ropcToken(kcClient, username) {
  const res = await kcClient.post(
    `/realms/${CONFIG.realm}/protocol/openid-connect/token`,
    {
      form: {
        grant_type: 'password',
        client_id: CONFIG.ropcClientId,
        client_secret: CONFIG.ropcClientSecret,
        username,
        password: USERS[username]?.password ?? `${username}123`,
        scope: 'openid',
      },
    },
  );
  if (!acceptable(res.status) || !res.json?.access_token) {
    throw new Error(`ROPC ${username}: HTTP ${res.status} ${JSON.stringify(res.json ?? res.body).slice(0, 160)}`);
  }
  return { status: res.status };
}

/** Authenticated GET with a pre-acquired session cookie. */
async function authedGet(client, path, label) {
  const res = await client.get(path);
  if (!acceptable(res.status)) {
    throw new Error(`${label}: HTTP ${res.status} ${String(res.body ?? '').slice(0, 160)}`);
  }
  return { status: res.status };
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main() {
  console.log(
    `load: scenario=${scenario} workers=${workers} duration=${durationSec}s warmup=${warmupSec}s ` +
      `target=${target} kc=${CONFIG.kcUrl}`,
  );

  // ---- preconditions + pre-warm the session BEFORE measuring --------------
  const sessionClient = createClient(target);
  const kcClient = createClient(CONFIG.kcUrl);

  await waitFor(
    async () => {
      if (scenario === 'token') return isReachable(kcClient, `/realms/${CONFIG.realm}/.well-known/openid-configuration`);
      if (await isReachable(sessionClient, '/api/health')) return true;
      return false;
    },
    {
      timeoutMs: 30_000,
      intervalMs: 500,
      description: 'target to become reachable',
    },
  ).catch((error) => fail(`target not reachable: ${error.message}`));

  if (scenario !== 'token') {
    if (!USERS[loadUser]) fail(`LOAD_USER="${loadUser}" is not a known stand user`);
    try {
      await loginAs(target, loadUser, USERS[loadUser].password).then((client) => {
        // Reuse the pre-warmed jar for the measured phase.
        sessionClient.jar.clear();
        for (const [name, value] of client.jar.entries()) sessionClient.jar.set(`${name}=${value}`);
      });
      console.log(`session pre-warmed for ${loadUser} (jar: ${sessionClient.jar.entries().map(([k]) => k).join(', ')})`);
    } catch (error) {
      fail(`could not pre-warm a session for ${loadUser}: ${error.message}`);
    }
  }

  // ---- task selection ---------------------------------------------------
  let ticket = 0;
  const nextKind = () => {
    const slot = ticket++ % 10;
    if (slot < 7) return 'databases';
    if (slot < 9) return 'me';
    return 'token';
  };

  async function task(workerId) {
    const kind =
      scenario === 'mixed' ? nextKind() : scenario;

    if (kind === 'token') {
      const username = tokenUsers[(workerId + ticket) % tokenUsers.length] ?? loadUser;
      return ropcToken(kcClient, username);
    }
    if (kind === 'me') return authedGet(sessionClient, '/api/auth/me', 'GET /api/auth/me');
    return authedGet(sessionClient, '/api/databases', 'GET /api/databases');
  }

  // ---- warm-up (discarded) ----------------------------------------------
  const warmupMs = warmupSec * 1000;
  if (warmupMs > 0) {
    const warm = await runPool({
      workers: Math.max(1, Math.floor(workers / 2)),
      durationMs: warmupMs,
      task,
    });
    const warmErrors = warm.filter((entry) => !entry.ok).length;
    console.log(`warm-up: ${warm.length} requests, ${warmErrors} errors (discarded)`);
  }

  // ---- measured phase ----------------------------------------------------
  const startedAt = new Date();
  const observations = await runPool({ workers, durationMs: durationSec * 1000, task });
  const endedAt = new Date();

  const elapsedSec = Math.max((endedAt - startedAt) / 1000, 0.001);
  const total = observations.length;
  const errors = observations.filter((entry) => !entry.ok).length;
  const errorRate = total ? errors / total : 0;
  const stats = latencyStats(observations.map((entry) => entry.ms));

  const statusCounts = {};
  for (const entry of observations) {
    const key = entry.ok ? String(entry.status) : `error:${entry.error ?? 'unknown'}`;
    statusCounts[key] = (statusCounts[key] ?? 0) + 1;
  }

  const result = {
    scenario,
    workers,
    durationSec,
    warmupSec,
    target,
    user: scenario === 'token' ? null : loadUser,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    elapsedSec: round(elapsedSec),
    totalRequests: total,
    errors,
    errorRate: round(errorRate, 4),
    rps: round(total / elapsedSec),
    latencyMs: stats,
    statusCounts,
  };

  // ---- human output ------------------------------------------------------
  console.log('');
  console.log(`=== load summary: ${scenario} ===`);
  console.log(`requests        : ${total} (${errors} errors, ${(errorRate * 100).toFixed(2)}%)`);
  console.log(`throughput      : ${result.rps} req/s over ${result.elapsedSec}s`);
  console.log(`latency (ms)    : min=${stats.min} mean=${stats.mean} p50=${stats.p50} p90=${stats.p90} p95=${stats.p95} p99=${stats.p99} max=${stats.max}`);
  console.log(`status counts   : ${JSON.stringify(statusCounts)}`);
  console.log(`LOAD_RESULT ${JSON.stringify(result)}`);

  await checks.run(
    `error rate ${(errorRate * 100).toFixed(2)}% <= MAX_ERROR_RATE ${(maxErrorRate * 100).toFixed(2)}%`,
    async () => {
      if (total === 0) throw new Error('no requests completed during the measured phase');
      if (errorRate > maxErrorRate) {
        throw new Error(`errors=${errors}/${total} (${(errorRate * 100).toFixed(2)}%)`);
      }
      return `errors=${errors}/${total}`;
    },
  );

  const failedChecks = checks.failed.length;
  checks.summary();
  process.exit(failedChecks === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`FATAL: ${error?.stack ?? error}`);
  console.error('RESULT: FAIL');
  process.exit(1);
});
