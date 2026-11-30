# redis-ui

**A fork of [RedisInsight](https://github.com/redis/redisinsight) that adds OIDC single sign-on and group-based
Role-Based Access Control — built for teams that share one Redis UI across many clusters.**

> This project is a fork. It is not affiliated with or endorsed by Redis Ltd.
> See [FORK.md](FORK.md) for provenance, upstream tracking and licensing.

![redis-ui browser, signed in](dev-environment/tests/browser/screenshots/gating-alice-browser.png)

---

## Why this fork exists

Upstream RedisInsight is a single-user tool: every request runs as an implicit "one user" and
there is no notion of *who* is calling or *what they may touch*. A single deployment serving
several teams — and dozens of Redis Sentinel clusters, often over TLS — cannot express
"team A administers cluster alpha, team B may only read cluster beta, and neither may touch
index 5".

redis-ui adds exactly that, without changing how you use RedisInsight day to day:

| Capability | What you get |
| --- | --- |
| **OIDC login** | Authorization Code + PKCE against any OIDC provider (Keycloak is the reference). Server-side sessions, `HttpOnly` cookie, no token in the browser. |
| **Group-based RBAC** | Roles are bound to identity-provider groups. Nested groups work (`/team/role`), with selectable matching. |
| **Scope by cluster** | A role applies to specific instances — by id, name, glob, regex or **tag**. |
| **Scope by logical DB index** | A role may be limited to specific Redis keyspaces, e.g. `[0, 1]`. |
| **Fine-grained actions** | `view` / `create` / `edit` / `delete` / `execute` / `publish` / … across keys, CLI, pub/sub, profiler, slow log, analysis, bulk actions, RDI and more. |
| **Permission-aware UI** | Controls you cannot use are hidden or disabled — the UI never invites a 403. |
| **Fail-closed** | If RBAC is enabled and a principal matches no role, it gets nothing. A broken policy refuses to boot rather than silently allowing everything. |
| **Sentinel + TLS** | Full Sentinel discovery over TLS with hostname verification left **on**. |
| **Declarative YAML** | Auth, RBAC and the server/cluster list live in three YAML files (`auth.yaml`, `rbac.yaml`, `clusters.yaml`) using Redis Feature Form’s vocabulary. |
| **Import from file** | Restore connections from JSON **or YAML** ("Import from file"), including the declarative `clusters:` schema. |

Single-user behaviour is the **default** and is unchanged: with `RI_AUTH_MODE` unset, redis-ui
behaves exactly like upstream RedisInsight.

---

## Quick start

Prerequisites: Docker with Compose v2.

```bash
git clone git@github.com:MichNG/redis-ui.git
cd redis-ui

# 1. build the image
docker build -t michng/redis-ui:dev .

# 2. bring up a complete demo stack (Keycloak + Postgres + two Sentinel-TLS clusters + the app)
cd dev-environment/stand
./gen-certs.sh          # private CA + per-service certificates
./gen-redis-conf.sh     # render redis/sentinel configs
docker compose up -d --wait
```

Open <http://localhost:5540> and sign in with one of the demo identities:

| User | Password | Keycloak group | Role | Effect |
| --- | --- | --- | --- | --- |
| `alice` | `alice123` | `/ri-admin` | `global_admin` | everything |
| `bob` | `bob123` | `/ri-viewer` | `viewer` | read/connect only |
| `carol` | `carol123` | `/ri-operator` | `operator` | operate the data plane, cannot add/remove clusters |
| `dave` | `dave123` | `/sentinel-alpha/ri-alpha-admin`, `/ri-beta-readonly` | `workspace_admin` + `model` | full control of **alpha**, read-only on **beta**, limited to indexes `[0,1]` on beta |
| `erin` | `erin123` | *(none)* | *(none)* | nothing — fail-closed |

`dave` is the interesting one: his access is scoped *per cluster* (and per index), which is the
whole point of the fork.

See [`dev-environment/`](dev-environment/) for the stand, the test harnesses and the gotchas
(the Keycloak realm lives in Postgres; containers copy their config at start, so use
`--force-recreate`).

---

## Configuration

Settings may be provided in a YAML file (preferred, Feature-Form-style) or as
per-field environment variables.

### Authentication

| Variable | Default | Meaning |
| --- | --- | --- |
| `RI_AUTH_CONFIG_FILE` | — | auth YAML (`auth:` block); wins over env |
| `RI_AUTH_MODE` | `single-user` | `single-user` (upstream behaviour) or `oidc` |
| `RI_OIDC_ISSUER` | — | expected `iss` claim (the URL users see) |
| `RI_OIDC_AUTHORIZATION_ENDPOINT` | — | browser-facing authorize URL |
| `RI_OIDC_TOKEN_ENDPOINT` | — | token endpoint (may be an internal hostname) |
| `RI_OIDC_JWKS_URI` | — | JWKS endpoint |
| `RI_OIDC_END_SESSION_ENDPOINT` | — | RP-initiated logout |
| `RI_OIDC_CLIENT_ID` / `RI_OIDC_CLIENT_SECRET` | — | confidential client |
| `RI_OIDC_REDIRECT_URI` | — | must be registered at the provider |
| `RI_OIDC_SCOPES` | `openid,profile,email` | requested scopes |
| `RI_OIDC_GROUPS_CLAIM` | `groups` | claim carrying group membership |
| `RI_SESSION_SECRET` | — | **required** when `RI_AUTH_MODE=oidc`; signs the session cookie |
| `RI_SESSION_TTL_SECONDS` | `3600` | idle session lifetime |

> **Split-horizon deployments.** The API may reach the provider on an internal hostname while
> users are redirected to a public one. The endpoints above are configured individually for
> exactly that reason; pin the provider's public hostname so `iss` stays stable.

### YAML configuration (Feature-Form-style)

Authentication, RBAC and the server/cluster list are configured in **dedicated
files**, mirroring Redis Feature Form. Auth (`RI_AUTH_CONFIG_FILE`) uses the
`auth:` block:

```yaml
auth:
  deploymentID: redis-ui-prod
  interactive:
    enabled: true
    clientIDs: [redisinsight]
    groups: { source: id_token, claim: groups }
  oidcIssuerURL: https://idp.example.com/realms/redis-ui
  oidcCLIClientID: redisinsight
  oidcCLIScopes: "openid profile email"
  oidcEndpoints:                 # RedisInsight extension (split-horizon)
    authorizationEndpoint: https://idp.example.com/realms/redis-ui/protocol/openid-connect/auth
    tokenEndpoint: https://idp.example.com/realms/redis-ui/protocol/openid-connect/token
    jwksUri: https://idp.example.com/realms/redis-ui/protocol/openid-connect/certs
  clientSecret: ...
  bootstrapGlobalAdmins:         # seeds the built-in global_admin role
    - { principalType: group, principalID: /ri-admin }
  session: { secret: ..., ttlSeconds: 3600 }   # RedisInsight extension
```

RBAC (`RI_RBAC_CONFIG_FILE`) uses a separate `rbac:` document — see
[Policy shape](#policy-shape). Complete examples:
[`dev-environment/stand/ri/auth.yaml`](dev-environment/stand/ri/auth.yaml) and
[`dev-environment/stand/ri/rbac.yaml`](dev-environment/stand/ri/rbac.yaml).

#### Environment-variable substitution

All three YAML files (`auth.yaml`, `rbac.yaml`, `clusters.yaml`) are expanded
against the environment **before** they are parsed, so a deployed file can
reference secrets and hostnames that are only known at runtime:

```yaml
auth:
  oidcIssuerURL: ${RI_OIDC_ISSUER}
  clientSecret: "${RI_OIDC_CLIENT_SECRET}"
  session:
    secret: ${RI_SESSION_SECRET}
clusters:
  - name: cache
    host: ${REDIS_HOST}
    port: ${REDIS_PORT}
    password: ${REDIS_PASSWORD}
```

| Syntax | Meaning |
| --- | --- |
| `${NAME}` | value of `NAME`; **startup fails** when `NAME` is unset |
| `${NAME:-default}` | `NAME` when set and non-empty, otherwise `default` |
| `${NAME-default}` | `NAME` when set, otherwise `default` (an empty value is kept) |
| `$${NAME}` | a literal `${NAME}` — escape hatch for regexes/docs |

Values are inserted verbatim before parsing, so unquoted placeholders also work
for numbers and booleans (`port: ${REDIS_PORT}`). Quote the placeholder when the
environment value may contain YAML metacharacters (`:`, `#`, leading spaces,
quotes): `password: "${REDIS_PASSWORD}"`. An unresolved placeholder without a
default aborts startup with an error naming the file and the variable, rather
than silently leaving a broken value behind.

### Authorization (legacy env / policy sources)

| Variable | Default | Meaning |
| --- | --- | --- |
| `RI_RBAC_CONFIG_FILE` | — | RBAC policy (YAML `rbac:` doc, bare YAML, or JSON) |
| `RI_RBAC_ENABLED` | `false` | master switch (legacy) |
| `RI_RBAC_CONFIG` | — | legacy: policy as inline JSON |
| `RI_DATABASES_CONFIG_FILE` | — | servers/clusters YAML added at startup |

### Policy shape

The five role IDs are the built-in roles of Redis Feature Form: `viewer`,
`operator`, `workspace_admin`, `global_admin`, `model`.

```yaml
rbac:
  enabled: true
  groupClaim: groups
  groupNormalization: { stripLeadingSlash: true, lowercase: false }
  failClosed: true
  roles:
    - name: workspace_admin
      scope:
        databases: [sentinel-alpha]     # "*" | id | name | "prod-*" | "re:<regex>"
        tags: [env:production]          # match by tag when the fleet is large
        indexes: [0, 1]                 # optional logical-DB allow-list
      subjects:
        - { provider: oidc, type: group, value: /sentinel-alpha/ri-alpha-admin, match: path }
      permissions:
        - { resource: database, actions: [view, connect] }
        - { resource: browser, value: ".*", actions: [view, edit] }
        - { resource: workbench, value: ".*", actions: [view, execute] }
```

* **Actions**: `ALL` expands to every action of the resource at load time.
* **`value`** is a *full-match* regular expression over the thing being acted on (a key name, a
  channel, a command). Omit it to mean "any".
* **Subjects** `match` is one of `exact` (default), `path`, `leaf`, `glob`, `regex` — because
  providers differ on whether they emit `ri-admin` or `/team/ri-admin`.
* **Evaluation** is allow-only and unions every matching role; a request is allowed when the
  union contains **all** required actions. There are no deny rules by design.

Ready-to-adapt policies: [`examples/rbac/`](examples/rbac/).

---

### Servers & clusters (`clusters.yaml`)

`RI_DATABASES_CONFIG_FILE` points at a declarative list of servers/clusters added
at startup (idempotent: re-applied on boot, removed when deleted from the file).
`type` is `standalone`, `sentinel` or `cluster`:

```yaml
clusters:
  - name: sentinel-alpha
    type: sentinel
    sentinels:                     # every Sentinel node; first = primary
      - { host: redis-a-sentinel-1, port: 26379 }
      - { host: redis-a-sentinel-2, port: 26379 }
      - { host: redis-a-sentinel-3, port: 26379 }
    password: redispw
    tls: true
    verifyServerCert: true
    caCertFile: /certs/ca.crt      # or caCert.certificate / caCertBase64
    master: { name: alpha, password: redispw }
  - name: local-standalone
    type: standalone
    host: redis
    port: 6379
```

See [`dev-environment/stand/ri/clusters.yaml`](dev-environment/stand/ri/clusters.yaml).

For `type: sentinel`, `sentinels:` lists every Sentinel node (`{ host, port }`); the first
entry is stored as the primary endpoint and the rest are used as fallback nodes. A lone
`host`/`port` pair remains valid for single-node Sentinel deployments.

### Importing connections (JSON or YAML)

**Import from file** accepts JSON or YAML. YAML may be:

- a bare list of connections (the same shape as the JSON export);
- a document with a top-level `databases:` list;
- a document with a `clusters:` list (the same schema as `clusters.yaml`) — each entry is
  normalized to a connection (`sentinelMaster`, `caCert`, …).

```yaml
# bare list (also supported: `databases:` or `clusters:`)
- name: orders-sentinel
  host: sentinel-1.example.com
  port: 26379
  tls: true
  verifyServerCert: true
  sentinelMaster: { name: orders, password: change-me }
```

See [`examples/import/databases.yaml`](examples/import/databases.yaml).

### UI changes vs upstream

The fork trims Redis Cloud marketing from the UI: the “Create FREE Cloud database” button
(databases list) and the cloud tile in the sidebar are removed, as are the “Discover Cloud
databases” tile and the Azure connectivity option. The sidebar “Star us on GitHub” link points
at this fork.

## Examples

| Example | What it shows |
| --- | --- |
| [`examples/rbac/`](examples/rbac/) | seven policies: admin, viewer, operator, per-cluster, per-index, tag-scoped, combined |
| [`examples/keycloak/`](examples/keycloak/) | a working Keycloak realm + how groups map to roles (including nested groups) |
| [`examples/clusters.yaml`](examples/clusters.yaml) | declarative servers/clusters for `RI_DATABASES_CONFIG_FILE` (standalone / sentinel / cluster) |
| [`examples/import/`](examples/import/) | sample YAML/JSON import files for “Import from file” |
| [`examples/compose/`](examples/compose/) | a minimal deployment: redis-ui + Keycloak + Postgres + a Redis instance |

---

## Testing

| Suite | Command | Scope |
| --- | --- | --- |
| RBAC engine (unit) | `npm run test:api --prefix redisinsight/api -- src/modules/rbac` | policy compilation and evaluation |
| Integration | `node dev-environment/tests/integration/run.mjs` | real OIDC logins, RBAC matrix, Sentinel-TLS |
| Data-plane matrix | `node dev-environment/tests/integration/permissions.mjs` | every role × allow/deny, incl. index scope |
| Load | `node dev-environment/tests/load/run.mjs mixed` | throughput and latency |
| Chaos | `node dev-environment/tests/chaos/run.mjs all` | IdP outage, Sentinel failover, latency |
| Browser | `node dev-environment/tests/browser/run.mjs` (Playwright) | sign-out, auth gate, permission-aware UI |

The browser suite exists because some of the defects found during development were invisible to
jsdom.

---

## Security notes

* Tokens never reach the browser: the ID token is verified once at login and the session lives
  server-side behind a signed `HttpOnly` cookie.
* `RI_SESSION_SECRET` is mandatory in OIDC mode; the process refuses to start without it.
* An invalid policy stops the process — a security control must not fail open.
* Denials are logged with the user, resource, required action and the actions actually granted,
  and the last 200 are exposed to holders of `audit.view`.
* The session store is in-process by design (no schema migration). **Move it to a shared store
  before running more than one replica.**

---

## License and attribution

redis-ui is distributed under the **Server Side Public License (SSPL) v1**, the same license as
upstream RedisInsight. See [LICENSE](LICENSE) and [FORK.md](FORK.md).

Upstream: <https://github.com/redis/redisinsight> — forked at `8b6567b` (v3.10.2).
All upstream copyright notices are retained. Files changed by this fork are listed in
[FORK.md](FORK.md).
