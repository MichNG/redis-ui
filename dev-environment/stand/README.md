# Integration stand — RedisInsight + Keycloak + Sentinel-TLS

Everything needed to exercise the RBAC/OIDC fork against realistic infrastructure:
a group-based Keycloak realm and **two independent Redis Sentinel clusters, fully
TLS-encrypted**, plus a toxiproxy instance for chaos injection.

## Topology

| Component | Container(s) | Host port | Notes |
| --- | --- | --- | --- |
| RedisInsight (fork) | `redis-ui-redisinsight-1` | 5540 | API + UI; OIDC + RBAC enabled |
| Keycloak 26 | `redis-ui-keycloak-1` | 8180 / 8543 | realm `redis-ui`, realm data in Postgres |
| Postgres 17 | `redis-ui-postgres-1` | — | Keycloak backing store |
| Sentinel cluster **alpha** | `redis-a-master`, `redis-a-replica`, `redis-a-sentinel-{1,2,3}` | 6390, 26379-26381 | master set `alpha` |
| Sentinel cluster **beta** | `redis-b-master`, `redis-b-replica`, `redis-b-sentinel-{1,2,3}` | 6391, 26382-26384 | master set `beta` |
| toxiproxy | `redis-ui-toxiproxy-1` | 8474, 16379-16381 | fronts the alpha sentinels |

All 12 Redis processes speak **TLS only** (`port 0` + `tls-port`), with
`requirepass redispw` on both the data nodes and the sentinels. Plaintext
connections are refused (verified by a negative test in the smoke script).

## PKI

`./gen-certs.sh` creates a private CA and per-service server certificates whose
SANs include the docker service name, `localhost` and `127.0.0.1`
(`stand/certs/`). A client (mTLS) certificate and a PKCS#12 bundle for Keycloak
are generated too.

## Sentinel-TLS: why it works end to end

Two details make TLS verification possible rather than merely "enabled":

1. **The sentinels are configured with `resolve-hostnames yes` and
   `announce-hostnames yes`**, so `SENTINEL get-master-addr-by-name` returns
   `redis-a-master` — a *hostname* — instead of a container IP. That value
   becomes ioredis's TLS `servername`, which then matches the certificate SAN.
   Without hostname announcement the client would be told a raw IP and
   verification could only be satisfied by turning it off.
2. **`tls-replication yes` on the sentinels.** Without it a sentinel talks
   plaintext to a TLS-only port and marks the master `s_down` — the failure mode
   is confusing (master discovery still answers), so it is asserted explicitly.

RedisInsight already sets `sentinelTLS` and `enableTLSForSentinelMode` from the
instance's `tls` flag, so no connector change was required.

## Configuration files (`ri/`)

Authentication, RBAC and the server/cluster list are three separate YAML files, mounted at
`/config` and selected by env vars:

| File | Env | Contents |
| --- | --- | --- |
| `ri/auth.yaml` | `RI_AUTH_CONFIG_FILE` | `auth:` block (OIDC issuer, client, scopes, bootstrap admins, session) |
| `ri/rbac.yaml` | `RI_RBAC_CONFIG_FILE` | `rbac:` policy with the five built-in role IDs |
| `ri/clusters.yaml` | `RI_DATABASES_CONFIG_FILE` | `clusters:` list added at startup (the two Sentinel clusters) |

All three files support `${NAME}`, `${NAME:-default}`, `${NAME-default}` and the
`$${NAME}` escape; placeholders are expanded from the API container's
environment before the YAML is parsed (an unresolved placeholder without a
default fails startup).

Each Sentinel cluster in `ri/clusters.yaml` lists all three Sentinel nodes via
`sentinels:`; the first entry is the primary and the rest are fallbacks.

`Import from file` in the UI accepts JSON or YAML (a bare list, `databases:` or `clusters:`).

## Usage

```bash
./gen-certs.sh          # once: private CA + server/client certs
./gen-redis-conf.sh     # render stand/redis/conf/*.conf from the templates

docker compose up -d --wait postgres keycloak \
  redis-a-master redis-a-replica redis-a-sentinel-1 redis-a-sentinel-2 redis-a-sentinel-3 \
  redis-b-master redis-b-replica redis-b-sentinel-1 redis-b-sentinel-2 redis-b-sentinel-3 \
  toxiproxy

# once the fork image exists (see ../docs/reports):
docker compose up -d redisinsight
```

Then open <http://localhost:5540> and sign in with one of the test identities.

### Test identities

| User | Password | Keycloak group | Effective RBAC role | What they can see |
| --- | --- | --- | --- | --- |
| `alice` | `alice123` | `/ri-admin` | `global_admin` | everything, all clusters |
| `bob` | `bob123` | `/ri-viewer` | `viewer` | read/connect on all, no writes |
| `carol` | `carol123` | `/ri-operator` | `operator` | data-plane operations, cannot add/remove clusters |
| `dave` | `dave123` | `/sentinel-alpha/ri-alpha-admin`, `/ri-beta-readonly` | `workspace_admin` + `model` | full control of **alpha**, read-only on **beta** |
| `erin` | `erin123` | *(none)* | *(none)* | nothing — fail-closed |

`dave` is the interesting one: his scope is *per cluster*, which is the whole
point of the exercise, and his alpha role is bound through a **nested** group
path, exercising `match: "path"`.

## Gotchas (both cost real debugging time)

* **The realm lives in Postgres, not in `kc-data`.** Re-importing the realm
  requires dropping `redis-ui_pg-data`; use `./reset-keycloak.sh`.
* **Containers `cp` their config at start**, so editing `redis/conf/*.conf`
  requires `--force-recreate` — `docker compose up -d` alone will not notice
  (the service definition did not change).
* **`KC_HOSTNAME` is pinned** to the public URL so the `iss` claim is stable
  while the API calls the token endpoint over the internal docker name
  (split-horizon).
* `requirepass` on sentinels is why `sentinelPassword` must match the database
  password; RedisInsight reuses `database.password` for the sentinel connection.
