#!/usr/bin/env bash
# Renders concrete redis/sentinel config files into stand/redis/conf/.
# The container only has to `cp` them, which keeps the compose commands
# free of quoting/substitution complexity.
set -euo pipefail

REDIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/redis"
CONF_DIR="$REDIS_DIR/conf"
mkdir -p "$CONF_DIR"

render() {
  local tmpl="$1" out="$2" name="$3" extra="$4" group="${5:-}" master_host="${6:-}" quorum="${7:-2}" tls_port="${8:-26379}"
  sed -e "s|__NAME__|${name}|g" \
      -e "s|__EXTRA__|${extra}|g" \
      -e "s|__GROUP__|${group}|g" \
      -e "s|__MASTER_HOST__|${master_host}|g" \
      -e "s|__QUORUM__|${quorum}|g" \
      -e "s|__TLS_PORT__|${tls_port}|g" \
      "$tmpl" > "$out"
  echo "rendered $(basename "$out")"
}

for cluster in a b; do
  case "$cluster" in
    a) master_group="alpha" ;;
    b) master_group="beta" ;;
  esac

  render "$REDIS_DIR/redis.conf.tmpl" "$CONF_DIR/redis-${cluster}-master.conf" \
    "redis-${cluster}-master" ""
  render "$REDIS_DIR/redis.conf.tmpl" "$CONF_DIR/redis-${cluster}-replica.conf" \
    "redis-${cluster}-replica" "replicaof redis-${cluster}-master 6379"

  for i in 1 2 3; do
    render "$REDIS_DIR/sentinel.conf.tmpl" "$CONF_DIR/sentinel-${cluster}-${i}.conf" \
      "redis-${cluster}-sentinel-${i}" "" "$master_group" "redis-${cluster}-master" 2 26379
  done
done

ls -1 "$CONF_DIR"
