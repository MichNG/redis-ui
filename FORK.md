# Fork provenance and modifications

**redis-ui** is a fork of **[RedisInsight](https://github.com/redis/redisinsight)** by Redis Ltd.

| | |
| --- | --- |
| Upstream repository | <https://github.com/redis/redisinsight> |
| Upstream branch tracked | `main` |
| Fork base commit | `fa8e1a582` — *chore(deps-dev): bump js-yaml from 3.15.1 to 3.15.2 (#6629)* (v3.10.2) |
| Fork branch | `feat/rbac-oidc-keycloak` |
| Diff against the base | `git diff --shortstat fa8e1a582..HEAD` |

## Licensing

Upstream RedisInsight is released under the **Server Side Public License, version 1 (SSPL v1)**.
redis-ui is a modified version of that program and is distributed under the **same license**
(see [`LICENSE`](LICENSE)). The upstream copyright notices are retained in full.

If you make redis-ui available to third parties as a service, SSPL §13 applies exactly as it
does to upstream: you must make the corresponding source available under the SSPL.

RedisInsight and Redis are trademarks of Redis Ltd. This fork is **not** affiliated with,
sponsored by, or endorsed by Redis Ltd.; the names are used only to describe the origin of the
code, as permitted by the license.

## What this fork changes

The fork is deliberately **additive**: with authentication not enabled it behaves like upstream.
The modifications fall into seven groups.

### 1. Authentication — `redisinsight/api/src/modules/auth/oidc/`

OIDC Authorization Code + PKCE against any compliant provider (Keycloak is the reference).

* `oidc.config.ts` — explicit per-endpoint configuration (so split-horizon deployments work),
  fail-fast validation.
* `oidc.service.ts`, `jwt.util.ts` — token exchange, JWKS caching, RS256 ID-token verification
  (`iss`/`aud`/`exp`/`nbf`/`nonce`, ±60 s skew), implemented on Node core modules only —
  **no new runtime dependency**.
* `session.store.ts` — opaque, HMAC-signed `HttpOnly` session cookie backed by a server-side
  session store; tokens never reach the browser.
* `oidc.controller.ts` — `/api/auth/{config,login,callback,me,logout}`, plus an audit endpoint.
* `oidc-auth.middleware.ts` — preserves the existing `res.locals.session`
  `{ userId, accountId, sessionId }` contract that every controller depends on.

### 2. Authorization — `redisinsight/api/src/modules/rbac/`

* `rbac.constants.ts` — resource × action catalogue for Redis (keys, CLI, pub/sub, profiler,
  slow log, analysis, bulk actions, RDI, fleet management…).
* `rbac.policy.ts` — loads and **validates** the policy (unknown resources/actions/match modes and
  uncompilable regexes fail at boot), expands `ALL`.
* `rbac.evaluate.ts` — the pure decision function (allow-only, union of grants, `containsAll`,
  scope matching by id/name/glob/regex/tag, and logical-DB index allow-lists).
* `rbac.service.ts` — configuration, reload, audit ring buffer.

### 3. Enforcement — guards, middleware, route annotations

* `common/guards/auth.guard.ts`, `common/guards/permission.guard.ts`,
  `common/decorators/{require-permission,public,request-principal}.decorator.ts`.
* `@RequirePermissions(...)` annotations across `database`, the whole `browser` data plane
  (string/list/hash/set/zSet/stream/redisearch/reJSON/array/vector-set/keys), `cli`,
  `workbench`, `pub-sub`, `profiler`, `slow-log`, `database-analysis`, `bulk-actions` and
  `redis-enterprise`.
* Visibility filtering for collection endpoints (e.g. `GET /api/databases` returns only the
  instances the caller may see) — denial and *visibility* are treated as different problems.

### 4. Frontend — permission-aware UI

* `ui/src/slices/auth/` — auth slice, `authService`, bootstrap.
* `ui/src/components/auth-gate/` — app-level gate that redirects to the IdP whenever a session is
  required but absent (route-level guards alone were not sufficient).
* `ui/src/components/hooks/usePermissions.ts`, `useInstancePermissions.ts`,
  `ui/src/utils/permissions.ts` — a client mirror of the server evaluation, tested against the
  same fixtures, including `allowedIndexesFor`.
* 30+ components hide or disable controls the current role cannot use (keys, workbench, pub/sub,
  profiler, analysis, bulk actions, fleet management).
* Redis Cloud marketing CTAs removed from the UI: the “Create FREE Cloud database” button on the
  databases list and the cloud tile in the sidebar, the “Discover Cloud databases” tile on the
  add-database screen, and the Azure connectivity option. The “Star us on GitHub” link points at
  this fork.

### 5. Build and test infrastructure

* `Dockerfile` — generate the OpenAPI client explicitly, so a cached dependency layer cannot
  leave the UI build without `redisinsight/api-client`.
* `dev-environment/` — a complete Docker stand (Keycloak, Postgres, two Redis Sentinel-TLS
  clusters, toxiproxy) plus integration, load, chaos and Playwright browser harnesses.

### 6. Configuration — YAML files (Feature-Form style)

* `api/src/utils/config-file.ts` — loads `RI_AUTH_CONFIG_FILE`, a `auth:` block mirroring Redis
  Feature Form (`deploymentID`, `interactive`, `oidcIssuerURL`, `oidcCLIClientID`,
  `oidcCLIScopes`, `allowHTTP`, `resourceServer`, `machineAuthEnabled`,
  `bootstrapGlobalAdmins`), with RedisInsight extensions `auth.oidcEndpoints` and
  `auth.session`.
* `RI_RBAC_CONFIG_FILE` — the RBAC policy (bare YAML/JSON or an `rbac:` document). The five
  built-in role IDs match Feature Form: `viewer`, `operator`, `workspace_admin`,
  `global_admin`, `model`; `auth.bootstrapGlobalAdmins` seeds `global_admin`.
* `RI_DATABASES_CONFIG_FILE` — a `clusters:` list (standalone / sentinel / cluster) added at
  startup through the idempotent pre-setup pipeline; `caCertFile` reads a PEM file. Sentinel
  entries accept a `sentinels:` list (`{ host, port }`) so every Sentinel node is dialed, not
  just the first one.
* Per-field `RI_*` environment variables remain supported and act as defaults.
* All three YAML files are expanded against the environment before parsing
  (`api/src/utils/env-substitution.ts`): `${NAME}`, `${NAME:-default}`,
  `${NAME-default}` and the `$${NAME}` escape. An unresolved placeholder without
  a default fails startup with the file and variable named.

### 7. Database import — JSON or YAML

* `api/src/modules/database-import/database-import.service.ts` — `Import from file` parses JSON,
  YAML and base64. YAML may be a bare list, a `databases:` list, or a `clusters:` list that is
  normalized to the import field schema (`sentinelMaster`, `caCert`, …).
* `ui/src/pages/home/components/import-database/ImportDatabase.tsx` — the file picker accepts
  `.json`, `.yaml` and `.yml`.

### Rebranding

`package.json` names (`redis-ui`, `redis-ui-api`), the product name, the UI `<title>`, the
Electron `productName`, the Docker image (`michng/redis-ui`) and this documentation.
Internal paths, module names and API routes keep their upstream names to keep merges tractable.

## Keeping upstream changes flowing

```bash
git remote add upstream https://github.com/redis/redisinsight.git   # if not present
git fetch upstream
git merge upstream/main          # resolve conflicts in the files listed above
```

The fork touches a constrained set of files (`git diff fa8e1a582..HEAD --name-only`), and RBAC
lives in two self-contained directories (`modules/rbac`, `modules/auth/oidc`), so upstream merges
should mostly be mechanical.

## Reporting issues

Please report redis-ui-specific issues (OIDC, RBAC, scoping, permission-aware UI) to this
repository. Upstream RedisInsight bugs belong at <https://github.com/redis/redisinsight/issues>.
