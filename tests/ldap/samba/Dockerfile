# A real Active Directory domain controller (Samba), for testing Helix's LDAP sign-in against AD's own quirks:
# sAMAccountName, userPrincipalName, memberOf, nested groups, disabled accounts. Test use only.
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends samba samba-ad-dc samba-ad-provision krb5-user winbind ldb-tools smbclient ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY start.sh /start.sh
RUN chmod +x /start.sh
EXPOSE 389 636
CMD ["/start.sh"]
