#!/bin/sh
# Provisions a domain HELIX.TEST on first start, then runs the domain controller in the foreground.
set -e
rm -f /etc/samba/smb.conf
samba-tool domain provision --use-rfc2307 --realm=HELIX.TEST --domain=HELIX --adminpass='Adm1n-Interop-pw!' \
  --server-role=dc --dns-backend=SAMBA_INTERNAL >/var/log/provision.log 2>&1
# Real AD refuses a simple bind without TLS; Helix needs LDAPS or StartTLS for that (covered by the OpenLDAP tests), so
# these tests talk plain LDAP on a local port.
sed -i '/^\[global\]/a\\tldap server require strong auth = no' /etc/samba/smb.conf
exec samba -i --no-process-group
