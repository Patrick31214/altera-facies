#!/usr/bin/env bash
# Makes a throwaway, self-signed platform seal for TEST stacks only (CI and SERVER_ROLE=test servers): a test CA and
# a seal certificate "Plataforma de Teste — Selo de Documentos" in a PKCS#12 file, printed as base64 on stdout.
# It is generated where it is used and never committed or shipped; production uses the platform's real certificate.
# Usage: infra/scripts/make-test-seal.sh <p12 password>
set -Eeuo pipefail
password="${1:?usage: make-test-seal.sh <p12 password>}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"
cat >ca.cnf <<'CNF'
[req]
distinguished_name = dn
prompt = no
x509_extensions = v3_ca
[dn]
C = BR
CN = Test Seal CA
[v3_ca]
basicConstraints = critical, CA:true
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
CNF
cat >seal.cnf <<'CNF'
[req]
distinguished_name = dn
prompt = no
utf8 = yes
string_mask = utf8only
[dn]
C = BR
O = Teste
CN = Plataforma de Teste — Selo de Documentos
[v3_seal]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature, nonRepudiation
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
CNF
openssl req -x509 -new -newkey rsa:3072 -nodes -keyout ca.key -out ca.crt -days 400 -config ca.cnf 2>/dev/null
openssl req -new -newkey rsa:3072 -nodes -keyout seal.key -out seal.csr -config seal.cnf 2>/dev/null
openssl x509 -req -in seal.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out seal.crt -days 365 \
  -extfile seal.cnf -extensions v3_seal 2>/dev/null
# 3DES/SHA-1 PBE: the format node-forge (the API's PKCS#12 reader) understands.
openssl pkcs12 -export -inkey seal.key -in seal.crt -certfile ca.crt -name "test seal" \
  -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -passout "pass:$password" -out seal.p12
base64 -w0 seal.p12
