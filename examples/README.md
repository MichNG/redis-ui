# Examples

Everything here is real configuration used by the fork's test stand — the policies are validated
against the actual policy compiler at build time (see `dev-environment/tests/`).

## RBAC policies (`rbac/`)

| File | Roles | Demonstrates |
| --- | --- | --- |
| [`01-platform-admin.json`](rbac/01-platform-admin.json) | `platform-admin` | a full administrator across every cluster and resource |
| [`02-viewer.json`](rbac/02-viewer.json) | `viewer` | read/connect only; every mutating action is absent |
| [`03-operator.json`](rbac/03-operator.json) | `operator` | operates the data plane but cannot add/remove clusters |
| [`04-scoped-by-cluster.json`](rbac/04-scoped-by-cluster.json) | `alpha-admin`, `beta-readonly` | the same user: admin on one cluster, read-only on another |
| [`05-scoped-by-index.json`](rbac/05-scoped-by-index.json) | `cache-team`, `session-team` | two teams sharing one cluster, separated by **logical DB index** |
| [`06-tag-scoped.json`](rbac/06-tag-scoped.json) | `production-oncall` | scope by **tag** — the model that scales to a large fleet |
| [`07-combined-multi-team.json`](rbac/07-combined-multi-team.json) | 5 roles | a realistic multi-team policy using every feature together |

Point the app at any of them:

```yaml
environment:
  RI_RBAC_ENABLED: "true"
  RI_RBAC_CONFIG_FILE: /config/rbac.json
volumes:
  - ./examples/rbac/07-combined-multi-team.json:/config/rbac.json:ro
```

### The three things worth understanding

**1. A role is bound to a group, not to a name convention.**
`subjects[]` says which claim value selects the role, and `match` says how to compare it — because
providers disagree:

| `match` | Matches | Typical input |
| --- | --- | --- |
| `exact` | `ri-viewer` | flat group names (`full.path=false`) |
| `path` | `/team/ri-admin` **or** `ri-admin` | nested groups (`full.path=true`) |
| `leaf` | last segment | when the parent is irrelevant |
| `glob` | `*/ri-admin` | one role across many parents |
| `regex` | `^/team-[ab]/` | anything else |

**2. `scope` answers "where", `permissions[].value` answers "what".**

```jsonc
"scope": { "databases": ["sentinel-alpha"], "tags": ["env:production"], "indexes": [0, 1] },
"permissions": [{ "resource": "browser", "value": "^app:", "actions": ["view"] }]
```

→ *on cluster alpha, in indexes 0 and 1, may read keys whose name starts with `app:`.*
`value` is a **full-match** regex; omit it for "any".

**3. Evaluation is allow-only and additive.** There are no deny rules. Every matching role
contributes; a request is allowed when the union of grants contains **all** required actions.
Two roles that each grant half the actions will jointly satisfy a two-action requirement.

## Keycloak (`keycloak/`)

* [`redis-ui-realm.json`](keycloak/redis-ui-realm.json) — a complete, importable realm: the
  `redisinsight` client (authorization code + PKCE), a `groups` claim mapper, the demo groups and
  users. Run `--import-realm` and it is ready.
* [`GROUPS.md`](keycloak/GROUPS.md) — how groups become roles, including nested groups and the
  `full.path` trap.

## Compose (`compose/`)

[`docker-compose.yml`](compose/docker-compose.yml) — a minimal deployment: redis-ui + Keycloak +
Postgres + Redis. For the full two-cluster Sentinel-over-TLS stand, see `dev-environment/stand/`.
