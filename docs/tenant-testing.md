# Testing Helix against your real identity provider

Helix's single sign-on, directory sign-in and provisioning are tested against independent real servers (Keycloak, Samba Active Directory, OpenLDAP) and against recorded request shapes of Okta and Entra. They have not met **your** tenant. These checklists take about an hour each. Do them on a test workspace or with a test account, not with the whole company. If anything fails, send the line that says what happened (the page's error, or the `[saml] sign-in refused (...)` line from `journalctl -u helix-web`) and the provider's own log entry for the attempt.

Before you start: Helix must be reachable from the provider over https (for SAML and SCIM), the Owner must keep a local password (it always does), and keep a second browser signed in as Owner so a bad setting never locks you out.

## SAML single sign-on (Okta, Microsoft Entra, ADFS, Google, others)

1. Administration → Authentication → **SAML single sign-on**. Note the **Entity ID** and **Assertion consumer service URL** shown there (also published at `https://<your domain>/api/v1/auth/saml/metadata`).
2. In the provider, create a SAML application with those two values. Name ID: email address. Send the attributes `email` (required) and `name`.
   - Okta: Applications → Create App Integration → SAML 2.0. Audience URI = the Entity ID, Single sign-on URL = the ACS URL.
   - Entra: Enterprise applications → New → Create your own → set up single sign-on → SAML. Identifier = Entity ID, Reply URL = ACS URL. Signing option: **Sign SAML assertion** (or response); SHA-256.
3. Copy from the provider into Helix: the IdP **Entity ID / issuer**, the **SSO URL** (https), and the **signing certificate** (PEM). Domain list: your email domain. Leave "create accounts" off for the first run.
4. Create a Helix account for your test person with the same email as in the provider. Sign in through the SSO button.
5. Expect: you land signed in. Then try: a person who is not assigned to the app (provider refuses), the wrong certificate (Helix refuses: `failed`), and a person with no Helix account (`no_account`).
6. If it fails, note the `sso_error=` code in the address and the server log line. Common causes: the issuer text differs by one character from what the provider sends (Entra: `https://sts.windows.net/<tenant>/`), the audience is not the Entity ID, or the attribute name is not `email` (Entra sends long claim URLs: set the email attribute to the one it sends).
7. Not supported by design: sign-in started from the provider's tile (IdP-initiated), single logout, encrypted assertions. Say if you need one.

## LDAP / Active Directory

1. A read-only **service account** in the directory (Domain Users is enough) and its distinguished name.
2. Administration → Authentication → **LDAP / Active Directory**: URL `ldaps://dc.example.com:636` (or `ldap://` with StartTLS on), CA certificate if the domain uses a private CA, the service account DN and password, **user base** (e.g. `OU=Staff,DC=example,DC=com`), and the filter:
   `(&(objectClass=user)(objectCategory=person)(|(sAMAccountName={{username}})(userPrincipalName={{username}})(mail={{username}})))`
   Email attribute `mail`, name attribute `displayName`.
3. Press **Test**: expect "connected" and the user base found. Active Directory refuses a plain simple bind, so use LDAPS or StartTLS.
4. Sign in as a test person by short name, by `name@domain` (user principal name) and by email. Expect all three to work for a person who already has an account (or with "create accounts" on).
5. Disable the person in the directory and try again: expect a refusal. Change their password in the directory: expect the new one to work.
6. For roles from groups: set the **group base** and a mapping from a group's distinguished name to a role; sign in a member and check their role in Administration → Users. Tick **include groups inside groups** to follow nesting.
7. If it fails: the exact error on the Test button, and whether the service account can see the user (try `ldapsearch` or `Get-ADUser` with that account).

## SCIM (Okta, Microsoft Entra provisioning)

1. Administration → Authentication → **Automatic provisioning (SCIM) → Turn on**. Copy the **SCIM base URL** (`https://<your domain>/api/v1/scim/v2`) and the token (shown once).
2. Okta: the SAML app → Provisioning → SCIM; connector base URL = the SCIM base URL; unique identifier field `userName`; authentication = HTTP header with the token; enable Push New Users, Push Profile Updates, Push Groups. Entra: Enterprise application → Provisioning → Automatic; tenant URL = the SCIM base URL, secret token = the token; press **Test connection**.
3. Assign one test person and one test group. Expect the person to appear in Administration → Users within one cycle (Entra: up to 40 minutes; "Provision on demand" is immediate).
4. Deactivate or unassign the person in the provider: expect the Helix account to be deactivated, not deleted.
5. Rename them or change a group's members: expect the change to arrive. Entra sends operation names like `Add`/`Replace` with capital letters and booleans as the text `"True"`/`"False"`: these are handled; report any 400 with the request it complains about (the provider's provisioning log shows it).
6. Keep the SCIM token as secret as a password; turning SCIM off and on makes a new one.

## What to send back

For each: what you did, what you saw, and (on failure) the error text plus the log line. With that, a fix is usually small.
