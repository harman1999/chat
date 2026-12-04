#!/usr/bin/env bash
#
# Makes a throwaway certificate authority and a directory server certificate for the
# integration tests' OpenLDAP container (docker-compose.test.yml, service `ldap-certs`, which
# runs this inside the container image and writes to a volume), so STARTTLS and ldaps:// can
# be tested with real certificate verification. The image's own CA expired long ago. Valid
# for 30 days; guards nothing real.
#
#   usage: make-certs.sh [directory]
set -euo pipefail

DIR=${1:-/certs}
mkdir -p "$DIR"
cd "$DIR"

openssl genrsa -out ca.key 2048 2>/dev/null
openssl req -x509 -new -key ca.key -sha256 -days 30 -subj "/CN=Helix Test CA" -out ca.crt

# RSA: the directory server (GnuTLS) reads it without fuss.
openssl genrsa -out ldap.key 2048 2>/dev/null
openssl req -new -key ldap.key -subj "/CN=ldap.helix.test" -out ldap.csr
cat > ext.cnf <<'CNF'
subjectAltName = DNS:localhost, DNS:ldap.helix.test
extendedKeyUsage = serverAuth
keyUsage = digitalSignature, keyEncipherment
CNF
openssl x509 -req -in ldap.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out ldap.crt -days 30 -sha256 -extfile ext.cnf 2>/dev/null

# slapd insists on DH parameters, in the plain "DH PARAMETERS" form (-dsaparam makes the
# X9.42 form, which it rejects). A standard named group is instant and needs no prime search.
openssl genpkey -genparam -algorithm DH -pkeyopt dh_param:ffdhe2048 -out dhparam.pem 2>/dev/null \
  || openssl dhparam -out dhparam.pem 2048 2>/dev/null

# The container's directory service runs as another user and must be able to read these. They guard nothing real.
chmod 644 ca.crt ldap.crt ldap.key dhparam.pem
rm -f ldap.csr ext.cnf ca.srl
echo "certificates written to $DIR"
