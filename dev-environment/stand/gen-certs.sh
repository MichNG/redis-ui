#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Generates the test PKI for the RedisInsight RBAC/OIDC stand.
#   CA  -> signs every server cert and the mTLS client cert
#   server certs carry SANs for the docker service names, localhost and the
#   loopback address so the same artefacts work inside and outside docker.
# ---------------------------------------------------------------------------
set -euo pipefail

CERT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/certs"
DAYS=${DAYS:-3650}

mkdir -p "$CERT_DIR"
cd "$CERT_DIR"

# ---------------------------------------------------------------- CA --------
if [[ ! -f ca.crt ]]; then
  openssl genrsa -out ca.key 4096 2>/dev/null
  openssl req -x509 -new -nodes -sha256 -days "$DAYS" \
    -key ca.key -out ca.crt \
    -subj "/C=DE/ST=Berlin/L=Berlin/O=RI-RBAC-Stand/OU=Test-PKI/CN=RI-RBAC Test Root CA" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign"
  echo "created CA"
fi

make_server_cert() {
  local name="$1"; shift
  local sans=("$@")
  [[ -f "${name}.crt" ]] && return 0

  openssl genrsa -out "${name}.key" 2048 2>/dev/null
  openssl req -new -key "${name}.key" -out "${name}.csr" \
    -subj "/C=DE/O=RI-RBAC-Stand/CN=${name}"

  local san_list="DNS:${name},DNS:localhost,IP:127.0.0.1"
  local extra
  for extra in "${sans[@]:-}"; do
    [[ -n "$extra" ]] && san_list="${san_list},DNS:${extra}"
  done

  openssl x509 -req -in "${name}.csr" -CA ca.crt -CAkey ca.key -CAcreateserial \
    -out "${name}.crt" -days "$DAYS" -sha256 \
    -extfile <(printf "subjectAltName=%s\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n" "$san_list")

  # redis refuses to start if the key is not readable by the redis user
  chmod 644 "${name}.key" "${name}.crt" ca.crt
  rm -f "${name}.csr"
  echo "created server cert ${name}"
}

# server certificates
make_server_cert redis-a-master
make_server_cert redis-a-replica
make_server_cert redis-a-sentinel-1
make_server_cert redis-a-sentinel-2
make_server_cert redis-a-sentinel-3
make_server_cert redis-b-master
make_server_cert redis-b-replica
make_server_cert redis-b-sentinel-1
make_server_cert redis-b-sentinel-2
make_server_cert redis-b-sentinel-3
make_server_cert redisinsight
make_server_cert keycloak
make_server_cert loadgen

# ------------------------------------------------- client (mTLS) cert -------
if [[ ! -f client.crt ]]; then
  openssl genrsa -out client.key 2048 2>/dev/null
  openssl req -new -key client.key -out client.csr \
    -subj "/C=DE/O=RI-RBAC-Stand/OU=clients/CN=ri-mtls-client"
  openssl x509 -req -in client.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
    -out client.crt -days "$DAYS" -sha256 \
    -extfile <(printf "subjectAltName=DNS:ri-mtls-client\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=clientAuth\n")
  chmod 644 client.key client.crt
  rm -f client.csr
  echo "created mTLS client cert"
fi

# keycloak realm wants a PKCS#12 keystore for HTTPS (optional https listener)
if [[ ! -f keycloak.p12 ]]; then
  openssl pkcs12 -export -in keycloak.crt -inkey keycloak.key \
    -out keycloak.p12 -name keycloak -passout pass:changeit -chain -CAfile ca.crt
  echo "created keycloak.p12"
fi

rm -f ca.srl
echo
echo "PKI ready in $CERT_DIR"
openssl x509 -in ca.crt -noout -subject -dates
