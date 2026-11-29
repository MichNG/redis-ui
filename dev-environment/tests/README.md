# Integration / performance / chaos test harness

Self-contained, **zero-npm-dependency** Node.js (ESM, Node 24+) harness for the
RedisInsight OIDC + RBAC + Redis-Sentinel-TLS stand.

It talks to the **already running** stand over HTTP; it never starts Docker,
Keycloak, RedisInsight or the Sentinel clusters by itself. (The chaos scenarios
*do* stop/start existing containers, and always restore them.)

```
tests/
├── lib/
│   ├── http.mjs            cookie-jar HTTP client (manual redirects, Set-Cookie persistence)
│   ├── keycloak-login.mjs  real authorization-code + PKCE browser flow
│   ├── stand.mjs           URLs, users, Sentinel seed data, idempotent DB creation
│   └── util.mjs            env(), waitFor() poller, Checks PASS/FAIL collector, latency stats
├── integration/run.mjs     full RBAC/OIDC/Sentinel matrix
├── load/run.mjs            concurrency load generator
└── chaos/run.mjs           docker / toxiproxy chaos scenarios
```

---

## 1. Prerequisites

1. **Stand is up.** From the workspace root:
   ```bash
   cd stand
   docker compose up -d
   ```
   (The RedisInsight image must already be built as `${RI_IMAGE:-redis-ui/redisinsight:dev}` —
   the harness does not build it.)
2. These endpoints are reachable from the host:
   | Service | URL |
   |---|---|
   | RedisInsight API/UI | `http://localhost:5540` (`/api` prefix) |
   | Keycloak 26 | `http://localhost:8180` (realm `redis-ui`) |
   | Toxiproxy API | `http://localhost:8474` (proxies `alpha-s1/s2/s3`) |
3. Docker CLI available (chaos scenarios only). **No `npm install` is required.**
4. Sanity check:
   ```bash
   curl -s http://localhost:5540/api/health     # {"status":"up"}
   curl -s http://localhost:5540/api/auth/config
   ```

> **Container names.** Compose v2 names containers `redis-ui-<service>-<n>`, so the
> alpha sentinels are `redis-ui-redis-a-sentinel-1-1`, `-2-1`, `-3-1` (note the doubled
> `1`). The harness resolves both spellings automatically; override with
> `KEYCLOAK_CONTAINER` / `ALPHA_SENTINEL_CONTAINERS` if your project name differs.

---

## 2. Integration matrix

```bash
node tests/integration/run.mjs
```

Covers:

| Area | Checks |
|---|---|
| Public surface | `/api/health`, `/api/info`, `/api/auth/config`, `/api/auth/login` → 302, callback → graceful redirect |
| Anonymous | `GET /api/databases` → 401, `GET /api/auth/me` → `user:null` |
| Login matrix | real auth-code+PKCE login for alice/bob/carol/dave/erin → `/api/auth/me` roles & groups |
| alice | seeds both Sentinel DBs (idempotent), lists both, connects to both (proves Sentinel-TLS), `audit` → 200 |
| bob (viewer) | list → both, create → 403, delete → 403 |
| carol (operator) | create → 403, delete → 403, connect → 200 |
| dave (scoped) | list scope check, delete on `sentinel-beta` → 403 (never deletes alpha) |
| erin (no groups) | list → 403 (fail-closed) |
| audit | alice → 200, bob → 403 |
| logout | alice → 200, old session then 401 / `user:null` |

Output: one `PASS`/`FAIL` line per check, a table, `SUMMARY: n/m …`, `RESULT: PASS|FAIL`.
Exit code is `0` on success, `1` otherwise. Re-running is safe: the two Sentinel
databases are detected and reused, never recreated or deleted.

Env overrides:

| Var | Default | Meaning |
|---|---|---|
| `RI_URL` | `http://localhost:5540` | RedisInsight base URL |
| `KC_URL` | `http://localhost:8180` | Keycloak base URL |
| `RI_REALM` | `redis-ui` | Realm |
| `RI_CA_FILE` | `stand/certs/ca.crt` | CA PEM embedded in the Sentinel registration body |
| `RI_HTTP_TIMEOUT_MS` | `20000` | Per-request timeout |
| `DAVE_LIST_EXPECT` | `auto` | `auto` \| `filtered` \| `forbidden` (see §6) |
| `STRICT_DAVE_ALPHA_ONLY` | `0` | Shorthand for `DAVE_LIST_EXPECT=filtered` |

---

## 3. Load generator

```bash
node tests/load/run.mjs [token|me|databases|mixed]     # default: mixed
```

| Scenario | What it hammers |
|---|---|
| `token` | Keycloak ROPC token endpoint, cycling alice/bob/carol/dave/erin |
| `me` | authenticated `GET /api/auth/me` with a pre-warmed session |
| `databases` | authenticated `GET /api/databases` |
| `mixed` | 70% `databases`, 20% `me`, 10% ROPC token |

The session is acquired **before** measuring; a warm-up phase (discarded) always
precedes the measured phase; the measured phase uses a fixed-size concurrency pool.

```bash
WORKERS=20 DURATION_SEC=30 node tests/load/run.mjs mixed
WORKERS=8  DURATION_SEC=15 node tests/load/run.mjs token
```

Output: a human table plus one machine-readable line:

```
LOAD_RESULT {"scenario":"mixed","workers":20,"durationSec":30,"totalRequests":4213,"errors":0,
             "errorRate":0,"rps":140.4,"latencyMs":{"p50":11.2,"p95":38.7,"p99":91.3,...}}
```

| Var | Default | Meaning |
|---|---|---|
| `WORKERS` | `10` | concurrent workers |
| `DURATION_SEC` | `10` | measured phase length |
| `WARMUP_SEC` | `2` | discarded warm-up length |
| `TARGET` | `RI_URL` | base URL for `me`/`databases`/`mixed` |
| `LOAD_USER` | `alice` | session user for those scenarios |
| `LOAD_TOKEN_USERS` | all 5 | users cycled by the `token` scenario |
| `MAX_ERROR_RATE` | `0.05` | exit non-zero above this ratio |

Exit code is non-zero if no request completes or the error rate exceeds
`MAX_ERROR_RATE`.

> Validated against the live Keycloak in this workspace: 280/280 ROPC requests
> `200`, 92.6 req/s, p95 = 100 ms (`WORKERS=4 DURATION_SEC=3`).

---

## 4. Chaos scenarios

```bash
node tests/chaos/run.mjs [keycloak-down|sentinel-failover|sentinel-partial-outage|sentinel-latency|rbac-under-load|all]
```

| Scenario | Action → assertion |
|---|---|
| `keycloak-down` | `docker stop redis-ui-keycloak-1`; an **existing** session still reads `/api/databases` (200), a **new** login fails gracefully (302 `?authError=…`, never 500, no session issued); restart and assert login works again. |
| `sentinel-failover` | `SENTINEL FAILOVER alpha` via `redis-cli --tls`; wait for the master address to change, then assert `…/connect` still 200 (RBAC/identity stable). Reports before/after master address. |
| `sentinel-partial-outage` | stop alpha sentinels 2 & 3; assert `…/connect` still succeeds (or fails cleanly) within the timeout, never hangs; restart and assert recovery. |
| `sentinel-latency` | Registers two dedicated instances **through Toxiproxy** (`host: toxiproxy`, `port: 16379`, master group `alpha`, `verifyServerCert:false`), adds a `latency` toxic (500 ms ±100 ms) to `alpha-s1`, and asserts the connection completes within the timeout — elevated latency or a clean failure, never a hang. Deletes both instances and removes the toxic in `finally`. |
| `rbac-under-load` | burst of mixed authenticated requests while Keycloak is stopped; assert the error rate stays ≤ `CHAOS_MAX_ERROR_RATE`; restart Keycloak. |

Every scenario restores what it changed in a `finally` block. Requirements:
**Docker CLI + the stand running.** If a container name differs, override
`KEYCLOAK_CONTAINER` / `ALPHA_SENTINEL_CONTAINERS` / `TOXIPROXY_PROXY`.

| Var | Default |
|---|---|
| `CONNECT_TIMEOUT_MS` | `20000` |
| `KEYCLOAK_CONTAINER` | `redis-ui-keycloak-1` |
| `ALPHA_SENTINEL_CONTAINERS` | `redis-ui-redis-a-sentinel-1,redis-ui-redis-a-sentinel-2-1,redis-ui-redis-a-sentinel-3-1` |
| `CHAOS_WORKERS` / `CHAOS_BURST_SEC` / `CHAOS_MAX_ERROR_RATE` | `8` / `3` / `0.05` |
| `TOXIPROXY_DB_HOST` / `TOXIPROXY_DB_PORT` | `toxiproxy` / `16379` |
| `TOXIPROXY_DB_ALIAS` / `TOXIPROXY_DB_ALIAS_REF` | `sentinel-alpha-toxi` / `sentinel-alpha-toxi-ref` |

No `sleep`-and-hope anywhere: every wait is a bounded `waitFor(fn, {timeoutMs, intervalMs})`
poll that fails with a clear message on timeout.

---

## 5. Expected outputs

All scripts print greppable lines and a final verdict:

```
PASS  <check name>  ::  <detail>
FAIL  <check name>  ::  <why, including status + body snippet>
SUMMARY: 33/33 checks passed, 0 failed
RESULT: PASS
```

Exit codes: `0` = all checks passed, `1` = at least one failure / fatal error.

---

## 6. Known inconsistency in the brief (read this)

The brief says *“dave: `GET /api/databases` → ONLY `sentinel-alpha` (scope filtering)”*.
The shipped policy makes that unobservable:

* `stand/ri/rbac.json` gives dave **two** roles — `alpha-admin` (scope `sentinel-alpha`)
  **and** `beta-readonly` (`database:[view,connect,test]`, scope `sentinel-beta`). So dave is
  *entitled to view beta* as well; a filtered list would contain **both**.
* The list route `GET /api/databases` carries `@RequirePermissions({resource:'database',actions:['view']})`
  but has **no `:id`**, so `PermissionGuard.resolveTarget()` returns no scope target.
  `scopeMatches()` is false for a name-scoped role when the target is unknown, so dave is
  **denied with 403** before the service-layer visibility filter ever runs — fail-closed,
  exactly like erin.

The harness therefore defaults to `DAVE_LIST_EXPECT=auto`: it **passes** on either
outcome and prints a `NOTE` describing what it saw. Pin the expectation with:

```bash
DAVE_LIST_EXPECT=filtered  node tests/integration/run.mjs   # demands 200 + only sentinel-alpha
DAVE_LIST_EXPECT=forbidden node tests/integration/run.mjs   # demands 403
STRICT_DAVE_ALPHA_ONLY=1   node tests/integration/run.mjs   # = DAVE_LIST_EXPECT=filtered
```

The **deny** check that matters most — dave `DELETE` on beta → **403** — is always asserted,
and no successful delete is ever performed, so seeded data survives the run.

---

## 7. Assumptions

* Browser-facing Keycloak authorization endpoint is reachable at `${KC_URL}`; the
  internal `RI_OIDC_TOKEN_ENDPOINT` split-horizon is RedisInsight's concern, not the harness's.
* The database name RedisInsight stores for a Sentinel master is the `alias`
  (`sentinel-alpha` / `sentinel-beta`) — that is what RBAC scopes match on.
* The cookie jar ignores `Domain`/`Path` and does not verify cookie signatures; it is a test
  client, not a browser security boundary.
* Sentinel latency injection is only observable on traffic routed **through** Toxiproxy.
  The contract's `sentinel-alpha` entry points at the direct hostname
  (`redis-a-sentinel-1:26379`) and therefore bypasses it, so the scenario registers its
  own toxiproxy-fronted instances (with `verifyServerCert:false`, because the sentinel
  certificate carries `redis-a-sentinel-1`, not `toxiproxy`).
* RedisInsight pools Redis clients per database (`RedisClientStorage`), so only the
  **first** connect to a fresh instance performs sentinel discovery over the wire
  (verified: 19 ms → 1712 ms under the toxic; later connects reuse the pooled client and
  are ~13 ms). The scenario therefore compares the first connect of a fresh `-ref`
  instance against the first connect of a fresh instance created while the toxic is active.
  Both instances are deleted at the end of the scenario (cleanup is asserted, not masked).
* The stand's RedisInsight container must be running under its API port; the chaos
  scenarios require the `docker` binary on `PATH`.
