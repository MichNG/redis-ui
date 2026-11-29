# How Keycloak groups become redis-ui roles

redis-ui does not invent users or roles. It reads a **claim** from the ID token (default:
`groups`) and asks, for each role in the policy, whether one of that role's `subjects` matches.

```
Keycloak group membership
        │  (token claim "groups")
        ▼
subjects[] matching   ──►   role.name            ──►   permissions + scope
```

The important consequence: **the group name is not the role name.** They only coincide if your
policy says so. Renaming a Keycloak group does not silently change anyone's rights — you have to
change the policy.

## Emitting the claim

Keycloak ships a *Group Membership* mapper. In a client scope (or directly on the client):

| Mapper setting | Value | Why |
| --- | --- | --- |
| `claim.name` | `groups` | must match `RI_OIDC_GROUPS_CLAIM` |
| `full.path` | `true` | keep the parent path — see the trap below |
| add to ID token | `true` | the ID token is what redis-ui verifies |
| add to userinfo | `true` | useful for debugging |

`examples/keycloak/redis-ui-realm.json` has this configured on the `redisinsight` client.

## The `full.path` trap

| `full.path` | Claim for a user in `/sentinel-alpha/ri-alpha-admin` |
| --- | --- |
| `false` | `["ri-alpha-admin", "ri-beta-readonly"]` ← the parent is **gone** |
| `true` | `["/sentinel-alpha/ri-alpha-admin", "/ri-beta-readonly"]` |

With `false`, two teams' `ri-admin` groups become indistinguishable, so scope can no longer be
expressed by group path. Use `true` and let `match` decide how strict to be:

```jsonc
// tolerant: matches the full path or the bare "ri-alpha-admin"
{ "provider": "oidc", "type": "group", "value": "/sentinel-alpha/ri-alpha-admin", "match": "path" }
```

redis-ui normalises a leading `/` away (`groupNormalization.stripLeadingSlash`), so `match:
"exact"` with `"value": "/ri-viewer"` and `"value": "ri-viewer"` are equivalent.

## The demo realm

`redis-ui-realm.json` creates realm **`redis-ui`** with these groups and users:

| User | Password | Groups |
| --- | --- | --- |
| `alice` | `alice123` | `/ri-admin` |
| `bob` | `bob123` | `/ri-viewer` |
| `carol` | `carol123` | `/ri-operator` |
| `dave` | `dave123` | `/sentinel-alpha/ri-alpha-admin`, `/ri-beta-readonly` |
| `erin` | `erin123` | *(none — demonstrates fail-closed)* |

`dave` is deliberately in a **nested** group to exercise `match: "path"`.

## Creating the same thing by hand

```bash
KC=https://keycloak.example.com
TOKEN=$(curl -s -X POST "$KC/realms/master/protocol/openid-connect/token" \
  -d grant_type=password -d client_id=admin-cli \
  -d username=admin -d password="$ADMIN_PASSWORD" | jq -r .access_token)

# a nested group
curl -s -X POST "$KC/admin/realms/redis-ui/groups" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"sentinel-alpha"}'
curl -s -X POST "$KC/admin/realms/redis-ui/groups/<parent-id>/children" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"ri-alpha-admin"}'
```

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| `/api/auth/me` shows `groups: []` for a user who is in groups | the claim mapper is missing, or attached to a scope the client does not request |
| everyone with *any* group gets the admin role | a subject uses `match: "glob"` with `"value": "*"` — that matches every group |
| a nested-group user gets nothing | policy uses `match: "exact"` but the token carries the full path; switch to `path` |
| rights changed without a policy change | a group was renamed, or `full.path` was toggled |
