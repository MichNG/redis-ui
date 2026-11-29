# Examples

Everything here is real configuration used by the fork's test stand — the policies are validated
against the actual policy compiler at build time (see `dev-environment/tests/`).

## RBAC policies (`rbac/`)

| File | Roles | Demonstrates |
| --- | --- | --- |
| [`01-global-admin.yaml`](rbac/01-global-admin.yaml) | `global_admin` | a full administrator across every workspace and resource |
| [`02-viewer.yaml`](rbac/02-viewer.yaml) | `viewer` | read/connect only; every mutating action is absent |
| [`03-operator.yaml`](rbac/03-operator.yaml) | `operator` | operates the data plane but cannot add/remove clusters |
| [`04-scoped-by-cluster.yaml`](rbac/04-scoped-by-cluster.yaml) | `workspace_admin`, `model` | the same user: admin on one workspace, resource-limited read on another |
| [`05-scoped-by-index.yaml`](rbac/05-scoped-by-index.yaml) | `workspace_admin`, `operator` | two teams sharing one cluster, separated by **logical DB index** |
| [`06-tag-scoped.yaml`](rbac/06-tag-scoped.yaml) | `operator` | scope by **tag** — the model that scales to a large fleet |
| [`07-combined-multi-team.yaml`](rbac/07-combined-multi-team.yaml) | all five built-in roles | a realistic multi-team policy using every feature together |

The role IDs are exactly the built-in roles of Redis Feature Form — `viewer`, `operator`,
`workspace_admin`, `global_admin`, `model` — so the two products are reasoned about the same way.

Each file is an `rbac:` fragment. Mount it as the RBAC policy file:

```yaml
environment:
  RI_RBAC_CONFIG_FILE: /config/rbac.yaml
volumes:
  - ./examples/rbac/07-combined-multi-team.yaml:/config/rbac.yaml:ro
```

For a complete deployment, pair it with a dedicated auth file (`RI_AUTH_CONFIG_FILE`) — see
`dev-environment/stand/ri/auth.yaml`. The same variable also accepts a bare (non-`rbac:`-wrapped)
YAML or JSON policy.

### The three things worth understanding

**1. A role is bound to a principal, not to a name convention.**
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

```yaml
scope:
  databases: [sentinel-alpha]
  tags: [env:production]
  indexes: [0, 1]
permissions:
  - resource: browser
    value: "^app:"
    actions: [view]
```

→ *on cluster alpha, in indexes 0 and 1, may read keys whose name starts with `app:`.*
`value` is a **full-match** regex; omit it for "any".

**3. Evaluation is allow-only and additive.** There are no deny rules. Every matching role
contributes; a request is allowed when the union of grants contains **all** required actions.
Two roles that each grant half the actions will jointly satisfy a two-action requirement.

## Servers & clusters

[`clusters.yaml`](clusters.yaml) — a ready-to-adapt `clusters:` list (standalone, sentinel,
cluster) for `RI_DATABASES_CONFIG_FILE`. The full stand uses `dev-environment/stand/ri/clusters.yaml`.

## Import files (`import/`)

The **Import from file** dialog accepts JSON or YAML. YAML may be a bare list of connections,
a document with a `databases:` list, or a document with a `clusters:` list (the schema above).

* [`databases.yaml`](import/databases.yaml) — a bare-list example (JSON export shape).

The declarative [`clusters.yaml`](clusters.yaml) is also importable.

## Keycloak (`keycloak/`)

* [`redis-ui-realm.json`](keycloak/redis-ui-realm.json) — a complete, importable realm: the
  `redisinsight` client (authorization code + PKCE), a `groups` claim mapper, the demo groups and
  users. Run `--import-realm` and it is ready.
* [`GROUPS.md`](keycloak/GROUPS.md) — how groups become roles, including nested groups and the
  `full.path` trap.

## Compose (`compose/`)

[`docker-compose.yml`](compose/docker-compose.yml) — a minimal deployment: redis-ui + Keycloak +
Postgres + Redis. For the full two-cluster Sentinel-over-TLS stand, see `dev-environment/stand/`.
