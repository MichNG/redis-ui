#!/usr/bin/env bash
# Re-imports stand/keycloak/realm/*.json from scratch.
#
# The realm lives in Postgres (KC_DB=postgres), so a fresh import requires
# dropping the *Postgres* volume -- wiping kc-data alone changes nothing.
set -euo pipefail

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo ">> stopping keycloak + postgres"
docker compose stop keycloak postgres >/dev/null
docker compose rm -f keycloak postgres >/dev/null 2>&1 || true

echo ">> dropping keycloak database volume (realm storage)"
docker volume rm redis-ui_pg-data

echo ">> starting postgres + keycloak (realm will be re-imported)"
docker compose up -d --wait --wait-timeout 300 postgres keycloak

echo ">> done. realm contents:"
KC=${KC_URL:-http://localhost:8180}
ADMIN=$(curl -s -X POST "$KC/realms/master/protocol/openid-connect/token" \
  -d grant_type=password -d client_id=admin-cli -d username=admin -d password=admin | jq -r .access_token)
curl -s -H "Authorization: Bearer $ADMIN" "$KC/admin/realms/redis-ui/client-scopes" \
  | jq -r '.[].name' | sort | tr '\n' ' '
echo
