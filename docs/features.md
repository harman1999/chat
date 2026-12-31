# Feature notes

_Moved out of README.md to keep it shorter. Linked from the README's [Feature notes](../README.md#feature-notes) pointer. One subsection per feature: what it is, where it lives in the code, and any rule worth knowing._


### Adding a person

**Admin → Users → Add member**, or `POST /api/v1/admin/users`. This creates the
account outright rather than inviting one into existence — there is no mail
transport here, so the administrator sets the first password and passes it on.
The password is generated from a look-alike-free alphabet, never echoed back by
the API, and shown once.

From a shell — useful before anyone can sign in to use the form:

```bash
npm run create-user -- --email ada@northwind.io --name "Ada Lovelace" --password "s3cret!"
```

Both go through `usersRepo.create`, so they cannot drift apart.

### Polls

Typing `/poll` in the composer, then a question and 2–10 options (one per line,
Shift+Enter between them), posts a poll: a real message (`kind: "poll"`) whose
body is the question, with its options and tallies alongside it
(`server/db/migrations/0054_polls.sql`: `polls`, `poll_options`, `poll_votes`).
Single-select — casting a second vote moves the person's one vote rather than
adding another, and `DELETE /api/v1/messages/{id}/vote` retracts it. A poll can
close on its own: `closesAt` (a time) and/or `maxVotes` (a vote count), checked
on every vote in `src/app/api/v1/messages/[id]/vote/route.ts`. Votes update
everyone looking at the channel live over the socket (`poll.voted`), without
ever telling them which option anyone else picked — only the counts travel;
each person's own choice is kept in their own copy of the message.

### Voice messages

The mic button next to Attach a file (`src/components/chat/composer/voice-recorder-button.tsx`)
records with the browser's own `MediaRecorder` and attaches the result the same
way any picked file is attached — same ticket-then-PUT upload, same malware
scan, same size limit and storage; nothing on the server knows a file was
recorded rather than picked. What changed to let it play back: the file
content route (`src/app/api/v1/files/[id]/content/route.ts`) used to serve
anything that was not a genuine raster image as a bare download, even a real
audio file. It now also recognises a real audio container by its bytes
(`server/lib/audio.ts`: WebM/Opus, Ogg, WAV, MP4/AAC, MP3) and serves it
inline — but only when the upload was *also* declared as `audio/*` at upload
time, so a video file (also a "ftyp" container) is never relabelled as
playable audio; it stays exactly the download it always was. `AudioCard`
(`src/components/messages/attachment-list.tsx`) is the inline `<audio>`
player shown for an audio attachment.

### Read receipts

"Seen by …" under your own latest message in a conversation — a DM, group DM,
or a channel with few enough members that it stays meaningful
(`server/repo/channels.ts`: `MAX_RECEIPTS_MEMBERS`, 12; everywhere else
`GET /api/v1/channels/{id}/receipts` comes back empty rather than erroring, so
nothing special is needed on the large-channel side). No new table: it reads
the same per-person `channel_members.last_read_at` cursor the unread badge
already uses, and a message counts as seen once a member's cursor has passed
its time. Marking a channel read now also announces `channel.read` over the
socket (`{ channelId, userId, lastReadAt }`) where receipts are shown at all,
so an open conversation updates live rather than only on next load — unlike a
poll's vote, a read cursor is not private, so nothing here is hidden from
anyone who can already see who is in the channel.

### Inline translation

"Translate to …" on any message (a language submenu in its hover menu) calls
`POST /api/v1/messages/{id}/translate` and shows the result under the message,
with a button back to the original — nothing is stored or sent to anyone
else, so there is no "whose translation is this" to keep straight. Goes
through DeepL (`server/lib/translate.ts`); set `DEEPL_API_KEY` (and optionally
`DEEPL_API_URL`, for a self-hosted gateway) or the action answers "not set up"
rather than failing oddly. A provider outage answers "try again", never a
crash — the same convention outgoing mail already uses for an unreachable
SMTP server.

### Board labels and checklists

A board's labels (`server/db/migrations/0055_board_labels_checklists.sql`:
`board_labels`, from a small fixed colour palette) are shared by the whole
board, not per-card — made once, then toggled on and off any of its cards
(`board_card_labels`), and removing one clears it everywhere at once rather
than leaving it dangling on cards no one is looking at. Each card also gets
its own flat checklist (`board_checklist_items`); its done/total count shows
on the card itself in the board view, same as a comment count, so progress is
visible without opening the card. Both reuse the task board's existing
`board.updated` realtime event and permission checks — nothing new to
announce or to lock down.

A board also opens in **Table** or **Calendar** view, not just Kanban
columns — a view switcher sits above the columns. Table lists every card
from every column as one sortable-by-eye list (column, assignee, due date,
labels, checklist progress); Calendar lays cards out on a month grid by due
date, with undated cards listed below it. Both are read from the same board
data the Kanban view already fetches, so there's no new endpoint; clicking a
card in either view switches back to Board view with that card already
expanded for editing.

### Boards ("My tasks")

A **Boards** entry sits in the main sidebar, next to Threads and Mentions,
badged with how many cards are assigned to you. It opens a workspace-wide
view — **Assigned to me** and **Assigned by me** — built from
`boardsRepo.myCards()` (`server/repo/boards.ts`), which finds every card
across every channel's board where you're the assignee or the one who added
it (`board_cards.created_by`, already on the table), scoped to channels
you're actually a member of via the same `channel_members` join the Mentions
and Saved lists already use. No migration was needed. Clicking a card
switches to its channel and opens the board with that card already expanded
(`useOpenBoardCard`, mirroring how a mention's "Jump to message" works).

### Integrations

**Admin → Integrations** covers bot accounts, incoming webhooks, outgoing
webhooks, slash commands, OAuth 2.0 applications and outgoing OAuth connections.
`docs/integrations.md` has the full design. In short: every credential is shown
once and stored as a hash; a bearer token can neither administer the workspace
nor change the account it acts as; and every outbound call goes through the SSRF
guard in `server/lib/outbound.ts`.

Typing `/` at the start of the composer opens the command list. Sending **runs**
the command rather than posting it as text.

`/oauth/authorize` is the consent screen a third-party application sends people
to; it renders scopes in plain English and names the redirect target. Every
integration can be disabled without being deleted. An outgoing webhook or slash
command may authenticate with a stored OAuth connection, whose token is
refreshed on demand.

### Email and password reset

Helix sends mail over SMTP (`SMTP_*` in `.env.local`). Locally that goes to
**Mailpit**, a catch-all inbox started by `npm run db:up`: nothing leaves the
machine, and everything the app sends can be read at <http://localhost:8026>.
In production, point `SMTP_HOST` at your provider. With no host set, features
that need mail say so instead of pretending to send.

**Running without email (no SMTP credentials).** Everything works except the emails themselves: sign-in, channels and files
need no mail. Forgot-password says to ask an administrator, who resets it under **Administration → Users**; an invitation
created without addresses is a link you copy and share; security alerts and notification emails are simply not sent (the
in-app bell and push still work). Set up with `./scripts/setup-production.sh --no-mail` (or `MAIL_DISABLED=true` in
`.env.production`) so the configuration checklist (`scripts/preflight.sh`) accepts it instead of warning. The mail tests
(`tests/integration/*mail*`, password reset) use a built-in test mail catcher, so they need no credentials and run in CI as usual.

**Forgot password** on the sign-in page emails a link to
`/reset-password?token=…`. The link works once and expires after an hour, only
its hash is stored, and asking again replaces the earlier link. Every address
gets the same answer, so the page cannot be used to find out who has an account;
requests are limited per address and per IP. Choosing a new password ends every
session that person had, records an audit entry, and sends a "your password was
changed" notice. Administrators can still reset someone's password by hand under
**Administration → Users**.

### Notification emails

**Settings → Notifications → Email** switches on emails about mentions and direct
messages (on by default). An email is sent only when all of these hold: the
setting is on; the person is away or offline (not at the app, not on Do not
disturb); it is outside their quiet hours, in their own time zone; and their
channel or direct-message level is not "Nothing" (direct messages need "All
messages"). There is at most one email per person per conversation every 10
minutes. Nobody is emailed about a channel they are not in. The rules are in
`server/lib/notify-email.ts`, in one readable function.

Two more reasons to be emailed (and pushed to phones), both for channel messages in channels the person is in, and neither if
they were already told because they were mentioned:

- **Replies in a thread you follow** (you follow a thread when you start it or reply in it, or choose Follow). Controlled by
  **Thread replies** in Settings → Notifications; it does not depend on the channel level.
- **Watch words** (**Keywords** in Settings → Notifications): a message containing one of your words, whole word, any case
  (`deploy` matches "Deploy!" but not "redeployment"). Not sent if your channel level is "Nothing". Nobody has any keywords
  until they add some.

### SAML single sign-on

**Administration → Authentication → SAML single sign-on** connects a SAML 2.0
identity provider (Okta, Microsoft Entra, OneLogin, ADFS, Keycloak…). Give the
provider two things from the page: the **Entity ID** (audience) and the **reply
(ACS) URL**; the same details are at `/api/v1/auth/saml/metadata` for import. Then
paste the provider's entity ID, sign-in URL and signing certificate (up to three,
so one can be rotated without a gap), and say which attribute holds the email
(default `email`; a NameID that is an email address also works).

- **Same rules as OpenID Connect:** allowed email domains, optional creation of
  Members, "require single sign-on" (passwords off for everyone but the owner, who
  must have signed in once through SAML first). Both can be on at once; the sign-in
  page shows a button for each.
- **What is checked.** The response must be signed (SHA-256 or better; SHA-1 is
  refused), come from the configured issuer, be addressed to this server (audience,
  recipient, destination), be within its validity window, answer a request this
  server made, and never have been seen before. A response with a DOCTYPE or entity
  is refused, as is an unsigned assertion beside a signed one. The browser that
  finishes the sign-in must be the one that started it (a cookie plus a one-time
  RelayState), which stops login-CSRF.
- **Not included (on purpose).** Sign-in started from the provider's dashboard
  (IdP-initiated), and single logout: both are weaker or need state this app does not keep.
- **The server log** says why a response was refused; the person only sees "could
  not be completed". The usual causes: the provider signs with SHA-1 (switch it to
  SHA-256), the certificate was rotated, or the clock is more than a minute off.

### Single sign-on

**Administration → Authentication → Single sign-on** connects an OpenID Connect
provider (Google, Microsoft Entra, Okta, Auth0, Keycloak …). Enter the provider's
issuer address, client ID and client secret (stored encrypted, never shown
again), and add the **redirect address** shown there to the provider. The sign-in
page then offers "Sign in with {name}".

- **Who gets in.** A person already linked to the provider identity (by its
  stable id, not their email); else the account whose email the provider has
  *verified*; else — only if "Create accounts for new people" is on — a new
  Member. Allowed email domains limit who can be linked or created; creating
  accounts needs at least one domain, so a public provider cannot let in
  everyone.
- **Requiring it.** Turns passwords off for everyone except the owner, who can
  always use one if the provider is down. An administrator must have signed in through single
  sign-on themselves first (the owner is not asked: they never sign in that way). Members of a workspace that requires it get no
  password-reset emails.
- **What is checked.** Authorization-code flow with PKCE, a one-time `state`
  bound to the browser by a cookie, a nonce, and the ID token's signature,
  issuer, audience and expiry (asymmetric algorithms only). The provider's
  address goes through the same private-address guard as webhooks.
- **SAML 2.0** is a separate section just below it (**Administration → Authentication → SAML single sign-on**). Directory sign-in (LDAP) and automatic provisioning (SCIM) have their own sections.

To try it locally without a real provider: `docker compose --profile sso up -d
mock-oidc`, then use issuer `http://localhost:8099/helix`, any client ID and
secret, and sign in with whatever username and email claims you type into its
form. Stop it with `docker compose --profile sso stop mock-oidc`.

### Two-factor sign-in

Anyone can turn on a second step in **Settings → Profile → Sign-in → Two-factor
authentication**: after the password, a 6-digit code from an authenticator app
(Google Authenticator, 1Password, Authy, Microsoft Authenticator …). Turning it on
asks for the password, shows a QR code (or a key to type in), and only switches on
once a code from the new entry has been entered. Ten one-time **recovery codes**
are shown once — each signs in once if the phone is lost, and "New recovery
codes" replaces the set.

- **Requiring it.** **Administration → Authentication → Two-factor authentication**
  makes it mandatory. People without it are walked through setting it up at their
  next sign-in, before they get a session. You must have it on yourself first, so
  you cannot lock yourself out. It cannot be turned off by someone in a workspace
  that requires it. Sessions already open are not interrupted. It does not apply to
  single sign-on, where the identity provider decides, nor to bots and tokens.
- **A lost phone.** An administrator opens **Users → ⋯ → Reset two-factor**; the
  person is signed out and can start again. Like a password reset, it works only
  on people below you in rank. For the **owner**, who has no one above them:
  `npm run reset-two-factor -- --email owner@example.com`.
- **How it is checked.** Standard TOTP (RFC 6238; SHA-1, 6 digits, 30 s, one step
  of clock drift either way). A code works **once** — it cannot be replayed in its
  window. A correct password alone gives no session: the browser holds a
  short-lived challenge (5 minutes, 5 wrong codes, single use), and attempts are
  also limited per account (10 per 15 minutes) and per address. The secret is
  stored encrypted; recovery codes only as hashes. Changing or turning off the
  setting asks for the password *and* a current code.
- **Everything is audited**: turning on and off, recovery-code use (as a warning),
  regeneration, and administrator resets (critical).
- **Not included.** Hardware keys / passkeys (WebAuthn) and SMS codes.

### LDAP / Active Directory

**Administration → Authentication → LDAP / Active Directory** lets people sign in with the
password they already have in the company directory — OpenLDAP, Active Directory, FreeIPA,
389 DS and anything else that speaks LDAP. They type their **email address** and directory
password on the normal sign-in page. The directory checks the password; **Helix never stores
it.** You need:

| Setting | Example |
|---|---|
| Directory address | `ldaps://dc.example.com` (or `ldap://…` with **STARTTLS** on). List up to 5 servers, separated by spaces or commas, for failover |
| CA certificate | only if the directory uses a private authority (paste the PEM) |
| Service account + password | a read-only account that can search for people; used to *find* them, never to sign anyone in |
| Search base | `ou=people,dc=example,dc=com` |
| Search filter | `(&(objectClass=inetOrgPerson)(\|(mail={{username}})(uid={{username}})))` — `{{username}}` is what the person typed; add a group condition to limit who may sign in |
| Attributes | email, name, and optionally job title and department |

The **OpenLDAP** and **Active Directory** buttons fill the usual values (the Active Directory
one skips computers and switched-off accounts). **Test the connection** and **Try a person**
check everything without saving or signing anyone in — try a real person, with their password,
before turning it on.

How a sign-in goes:
1. The service account finds the one person the filter matches (two matches, or none, is a refusal — never "the first").
2. Helix asks the directory to sign in **as that person** with the password typed.
3. If it accepts, the person is matched to their Helix account **by email** — the directory's email must be the account's email — and the account is marked directory-managed; their name, title and department are brought up to date. With **Create accounts for people in the directory** on, someone with no account yet gets one as a **Member** (joined to `#general`, no password of their own). Narrow the filter to who should be let in.
4. Everything after is the same as any sign-in: lockout after 10 failures, two-factor or a passkey if they have one (or the workspace requires it), the new-device email, deactivation, and the audit log (`auth.ldap_login`, `ldap.user_created`, `ldap.settings_updated`).

**Require the directory** turns off members' local passwords; the **owner always keeps one**, so a
**The owner never signs in through a directory or single sign-on** (since 2026-12-09): the owner signs in with their password, whatever is configured, and no provider is ever linked to the owner's account. Whoever may change those settings can make a provider vouch for any email address, so this keeps an administrator from signing in as the owner that way. The owner is therefore also not asked to prove a provider works before requiring it.

**An address that was only claimed is not linked.** An email a person changed to themselves, or typed on an invite link, is marked unconfirmed (nothing is sent to prove it). Single sign-on and the directory will not link a sign-in to such an account, so nobody can claim a newcomer's address first and share that person's account. An administrator who knows the address is theirs confirms it: `PUT /api/v1/admin/users/<id>/email-verified {"verified": true}` (needs the "Assign roles" permission, and not for oneself).
directory outage or a wrong setting cannot lock everyone out. If the directory cannot be reached,
members get a plain "directory unavailable" (503) — not a wrong-password failure, so it does not
count toward a lockout. Without the requirement, a local password is simply the fallback.

**Removing people.** Someone removed from the directory can no longer sign in. They are also **signed out
automatically**: every hour (`LDAP_SYNC_MINUTES`, default 60) the gateway looks up each directory-managed
person who is signed in, and ends the sessions of anyone the directory no longer has (or whose name now points at
someone else's address); the audit log records `ldap.signed_out_removed`. It is careful: it concludes nothing if the
directory cannot be reached, the service account is refused or the search base cannot be read; it never touches the
owner or people without a live session; and if five or more people (and over a quarter of those checked) vanish at
once it assumes the search base or filter is wrong, signs nobody out and says so in the log. It only ends sessions:
the account stays (deactivate in Administration → Users, or use SCIM, which does it for you).
**Ask the directory again every …** (default 1 day) still caps the longest a session can last.

What protects it:
- **Filter injection:** the typed name is escaped (RFC 4515) before it goes into a filter; `*`, `)(`, `\` and NUL are values, never syntax.
- **The empty-password trap:** many servers treat a bind with a name and an empty password as an anonymous login that *succeeds*. An empty (or NUL-containing) password is never sent.
- **Sign in with a username:** the sign-in box also takes a bare name (no `@`), such as `jsmith` or an Active Directory `sAMAccountName`. The directory is asked who that is (using your search filter, so it must match the name attribute), and the person's email from the directory picks the account. A username only works through a directory: it never opens a local password, and with no directory it fails like any wrong password. It needs the workspace link when several workspaces have a directory (up to 5 are tried). Without **Create accounts automatically**, the person must already have an account. Letters, digits, `.`, `_` and `-`, up to 64 characters.
- **Several servers:** they are tried in the order listed, and the next one is used only when one cannot be reached (down, unresolvable, certificate problem). A wrong service-account password stops at once (it would fail everywhere and could lock the account), as does any setting error. Every listed server must be encrypted.
- **Encryption is required:** `ldaps://`, or `ldap://` with STARTTLS. Plain `ldap://` is refused unless the server runs with `LDAP_ALLOW_INSECURE=true` (a local-trial switch; production start-up warns if it is on). Certificates are **always verified**, against the system authorities or the CA you pasted, including that the name matches.
- **Where a directory may be:** private addresses are normal; link-local and cloud-metadata addresses (169.254.x.x), "this host" and multicast never are; this machine itself only when the install allows private targets. The name is resolved and checked once, and the connection goes to the address that was checked.
- The service account's password is **encrypted at rest** and never returned; the audit log never contains it.

- **Groups to roles:** set **Where groups are** (the group base, e.g. `ou=groups,dc=example,dc=com`) and add rows of *group DN → role*. At each directory sign-in the person's role is set from the groups they are in (`member` or `uniqueMember`). Direct groups only, unless you tick **Include groups inside groups**: then the groups those are in count too, up to 10 levels and 1000 groups, and a loop of groups is harmless. This works the same on OpenLDAP and Active Directory because Helix walks the groups itself rather than using AD's chain rule. In several mapped groups they get the highest role (Administrator over the rest; among equal roles, the one listed first); in none, they get **People in none of these groups** (or keep their role, if that is left as "keep their role"). Rules that keep this safe:
  - The **Owner is never changed**, and no group can give the Owner role.
  - Only the Owner can map a group to Administrator; an administrator can map groups to roles below their own, and can leave an existing mapping as it is.
  - If the directory cannot answer the group question (a wrong group base, an outage), the role is **left alone** and sign-in carries on — never read as "left every group".
  - The role is set at sign-in, so a change in the directory shows at their next sign-in (and *Ask the directory again every…* bounds how long that can be). It also applies to accounts made at first sign-in. Each change is audited as `ldap.role_changed`.
  - *Try a person* shows their groups and the role they would get.

Trying it locally: `docker compose --profile ldap up -d openldap`, add `LDAP_ALLOW_INSECURE=true` to
`.env.local`, then use address `ldap://localhost:1389`, service account `cn=admin,dc=helix,dc=test`
(password `ldap-admin-password`), search base `ou=people,dc=helix,dc=test`, and sign in as
`ada.lovelace@helix.test` / `ada-demo-password`.

Tested against OpenLDAP, including STARTTLS and `ldaps://` with real certificates. **Not tested
against a real Active Directory** — the preset follows Microsoft's documented attributes; use
*Try a person* first. Not included: a background sync that applies group changes before the next sign-in, and changing a directory
password from Helix.

### Automatic provisioning (SCIM)

**Administration → Authentication → Automatic provisioning (SCIM) → Turn on** makes a token
and shows the **SCIM base URL** (`https://<your domain>/api/v1/scim/v2`). Give both to your
identity provider — Okta, Microsoft Entra ID, OneLogin or any SCIM 2.0 client — as an
HTTP-header (Bearer) token. From then on the provider creates people here, keeps their
details up to date, and deactivates them the moment they leave. Pair it with single sign-on:
people created by SCIM have no password of their own, so they sign in through the provider.

Each provider can have **its own token** (up to 5, each with a name such as “Okta”): **Add a token** makes another, **Remove** stops that one at once and leaves the rest, and **Turn all off** removes them all. Tokens are shown once and stored only as a hash.

| The provider does | What happens here |
|---|---|
| Creates a user | A **Member** is created (never an administrator), joins `#general`, and gets a password nobody knows. A role, group or password in the request is ignored. |
| Searches (`userName eq "…"`, `externalId eq`, `emails.value eq`, `id eq`) | Finds the person, so the provider links to an existing account instead of making a duplicate. Paged, 100 at most. |
| Updates name, display name, title, department, email | Applied. Changing the email warns the **old** address, like any email change. |
| Sets `active: false` (Okta, Entra) or deletes | The person is **deactivated and signed out everywhere at once**; sign-in is refused; **messages and history stay**. `active: true` brings them back. Nothing a provider does destroys data. |
| Touches an Owner or an Administrator | **Refused (403).** They are readable, never changeable, through SCIM — so a stolen provider token cannot lock the administrators out or hand anyone authority. Manage them in Administration → Users. |

How it is protected:
- The token is 256 random bits; only its **hash** is stored; it is shown once. There is one per
  workspace: **making a new one replaces the old at once**, and **Turn off** revokes it (people
  already created stay).
- The endpoints **ignore session cookies entirely** — a browser can never be tricked into
  calling them — and the token is useless on the rest of the API (and a session is useless here).
  Wrong tokens are throttled per address; real traffic is limited per token (1,000 a minute).
- Every create, deactivate, reactivate and email change is in the audit log as `scim.*`, recorded
  against whoever made the token, with `SCIM:` in the target. Making and revoking the token is
  `critical`.
- Provider quirks are handled: capitalised operations and the strings `"True"`/`"False"`
  (Entra), path-less patch objects (Okta), email filter paths, and attributes this server does
  not model (ignored, as the standard allows). Every value that is used is validated.

**Groups.** Groups the provider pushes (`/Groups`) become **teams** of the same name, and their members are the team's members — so joining a group puts someone in the team's channels, and leaving takes them out. It handles what Okta and Entra send: create with members, add, remove (by value list or `members[value eq "id"]`), replace, rename, `PUT`, and delete.

- The provider owns only the teams it created. A team made by hand is invisible to it (404 on read, change and delete), and a pushed group with the same name as one is refused (409).
- Groups **never change anyone's role**, whatever they are called ("Administrators" is just a team). Roles are managed in Helix, so a stolen provider token cannot hand out authority. Owners and administrators may be members of a team.
- Deleting a group deletes the team; its channels stay, and everyone keeps their access to them. A group's people must already exist (create users first); naming someone unknown is a 400. Up to 1,000 people in one request.
- Audited as `scim.group_created`, `scim.group_updated` and `scim.group_deleted`.

**Attribute mapping.** Administration → Authentication → **Attribute mapping** chooses where in the provider's user each field comes from: the sign-in address (`userName`, or the primary `emails` entry), the display name (`displayName`, `name.formatted` or the first name), the full name, the job title and the department — or "don't use the provider's", which leaves that field to people themselves (a provider's `PUT` then no longer blanks it). The defaults follow the standard. The **Try it** box shows what a sample user, pasted as your provider sends it, would become, without creating anything. A change applies from the provider's next request; nobody is changed retroactively, and it is audited as `scim.mapping_changed`. (`PUT/GET /api/v1/admin/scim/mapping`.) Roles, `active` and `externalId` are not mappable: they are never taken from anything but the standard attributes.

### SCIM bulk

`POST /api/v1/scim/v2/Bulk` (advertised in `ServiceProviderConfig`) takes up to 100 operations in one request. Each operation has a `method` (`POST`, `PUT`, `PATCH`, `DELETE`) and a `path` (`/Users`, `/Users/{id}`, `/Groups`, `/Groups/{id}`); a `POST` needs a unique `bulkId`, and later operations can refer to what it created as `bulkId:<name>` in `data` or in a path. Operations run in order, each by the same code as the single request with the same token, so the same validation, refusals (owners and administrators are never changed) and audit entries apply. A failed operation is reported in the response and the rest still run, unless `failOnErrors: N` is set, which stops after N failures. The request body is limited to 1 MB.

Not included: sorting, ETags and password sync.

### Passkeys

**Settings → Profile → Sign-in → Passkeys → Add a passkey.** A passkey is a key pair
kept on the person's device (phone, laptop, security key, or synced through their password
manager or account). The device asks for a fingerprint, face or PIN, and that is the proof.
It is used two ways:

- **Instead of a password.** The sign-in page has **Sign in with a passkey**: nothing to
  type, and it cannot be phished — a passkey made for this site does nothing on a look-alike.
  Because the device verified the person, it counts as password *and* second factor in one.
- **As the second step after a password.** Once someone has a passkey, a password sign-in
  asks for it (or a recovery code, or the authenticator app if they have one). A passkey
  alone therefore counts as "two-factor is on" — including for the workspace requirement.

How it works and what it protects:
- Only the **public** key is stored (`user_passkeys`), so a stolen database signs nobody in.
  The device must verify the person **every time** (user verification is required), the
  challenge is random, kept five minutes and **works once** (a captured response cannot be
  replayed), and a signature counter that goes backwards — a sign of a cloned key — is refused.
- The browser's answer must come from **exactly `PUBLIC_URL`'s origin**, and the passkey is
  bound to its **hostname**. Practical consequence: **changing the site's domain makes every
  existing passkey unusable** (people fall back to their password and add new ones). Pick the
  final domain before rolling passkeys out.
- Adding or removing one needs the **password** again, and sends an email; the first second
  factor an account gets also gets its **ten recovery codes**. A passkey cannot be removed
  while it is someone's only second factor and the workspace requires one.
- It is **not a way round the rules**: a deactivated account stays out, and where single
  sign-on is required passkeys stop working for everyone but the owner, like passwords.
- Failures all answer the same ("That passkey could not be used"), second-step failures
  share the two-factor limits (five wrong tries end the sign-in, ten pause the account, and
  the lockout emails and administrator alerts apply), and everything is in the audit log.
- An administrator's **Reset two-factor** removes passkeys as well as the app and the codes.
- Needs a browser with the platform's passkey API: Chrome 129+, Safari 18.4+, Edge, or
  Firefox 119+. Elsewhere the button is hidden and the password still works.

Not included: attestation checks (anyone's authenticator is accepted, which is the usual
choice outside regulated settings), accounts with no password at all, and setting up a
passkey during the forced setup that a workspace requirement triggers (that step is the
authenticator app; add a passkey afterwards in Settings).

#### Requiring passkeys, and autofill

- **Require a passkey for everyone** (**Administration → Authentication → Two-factor
  authentication**, you need a passkey yourself first). People without one add it at their next
  sign-in, before any session starts; someone with an authenticator app proves the code first.
  It also counts as two-factor, and the last passkey cannot be removed while it is required.
  Recovery codes still work as the way back in. Does not apply to single sign-on.
- **During a required two-factor setup** the person can pick a passkey instead of an app
  ("Use a passkey instead").
- **Autofill.** In browsers that support it, the email field offers the saved passkey in its
  dropdown; choosing it signs in with no button. The explicit button remains.

### Sign-in check (proof of work)

After three wrong passwords for an address (or from one network address), the next
sign-in must carry the answer to a small puzzle: the server sends a random string and the
browser finds a number that makes its SHA-256 hash start with a given number of zero bits
(16 ≈ about a second; up to 4 more as failures pile up). The person sees only "Running a
quick security check…". There is no third party and nothing to read or click, and no
data leaves your server. It makes every guess cost an attacker computing time; it does not
stop one who pays, which is what the lockout and two-factor are for. Each puzzle is random,
single-use and lapses after five minutes; failures are counted for any address typed, so it
reveals nothing about which addresses have accounts. `POW_MIN_BITS` (default 16) changes the
size; leave it. Behind a proxy set `TRUSTED_PROXY_HOPS`, or only the per-address-typed count applies.

### Security emails and account lockout

People are emailed about anything security-relevant on their own account, using
the same mail setup as everything else (nothing is sent without `SMTP_HOST`):

| Event | Email |
|---|---|
| Sign-in from a **new device** (browser + operating system) | Device, time, address. The account's first device is recorded quietly. |
| **10 wrong passwords in 15 minutes** | "Temporarily locked". One per window, however many guesses follow. |
| **10 wrong two-factor codes** after the right password | A serious warning: someone knows the password. |
| Two-factor turned on / off, recovery code used, new recovery codes | One each. |
| Password changed, **email changed** (sent to the *old* address), or reset by an administrator | One each. |

These cannot be turned off — an intruder could otherwise silence them first. Each
mail points only at the normal "Forgot password" page, never a "verify" link.

**Lockout.** Ten wrong passwords in 15 minutes lock the account until the window
ends — even the right password is refused meanwhile, and the answer is identical
for an address with no account, so a lock reveals nothing. Only failures count.
A password reset (by email link, or by an administrator) lifts it at once.
Trade-off: someone who knows an address can keep it locked; the owner is told and
can unlock it by resetting the password, and single sign-on is unaffected. Locks,
and two-factor lockouts, are written to the audit log.

**Unlocking, and alerts to administrators.** Administration → Users marks a locked
account with a red **Locked** badge, and its ⋯ menu has **Unlock account** (needs the
Authentication permission; only for people below your own level, like a password reset;
it clears the failed-attempt counts and nothing else, and is audited as `user.unlocked`).
One lockout is usually a typo, so it only reaches the person. Owners and administrators
are emailed when it stops looking like one — each at most once per window:

| Pattern | Alert |
|---|---|
| **3 different accounts** locked within an hour | "Several accounts were locked": someone is trying many (credential stuffing). Lists them. |
| **The same account locked 3 times** in 24 hours | "One account locked repeatedly". |
| Wrong two-factor codes after the **correct password** | "Someone has the password for …": two-factor stopped them, the password is known. |

Like the person's own notices, these cannot be turned off.

The same events appear **inside Administration**, as a red banner across the top of every
page for anyone who can manage authentication: how many accounts are locked out right now
(each with an **Unlock** button) and, if someone knew a password in the last 24 hours, a
plain statement of it. It says nothing when all is quiet.

### Scheduled messages

The clock beside **Send** writes a message now and sends it later: pick *In 1 hour*, *Tomorrow at 9:00*,
*Monday at 9:00*, or any date and time up to a year ahead. The gateway sends it (within about 15 seconds
of the minute chosen) **as its author, even if they are offline**, with everything a normal message
has: the live update, mentions, email and push, thread and watch-word notices, and outgoing webhooks.
**Scheduled messages** in the same menu lists a person's own (nobody else's), where each can be **edited** (the text, the time, or
both, in place) or cancelled. Editing is refused while the message is being sent, and a change is checked like a new one (a time
at least 20 seconds ahead and up to a year away; the sending checks still run when the time comes). One that was *Not sent* (a
rule blocked it, the channel was archived) can be fixed the same way: saving it puts it back in the queue, and it needs a new time.

**Files** can be scheduled too: attach them in the message box as usual, then pick a time (a file alone is enough; up to 10). They
are stored when attached, and go onto the message when it is sent. Until then they are marked as spoken for, so the daily sweep of
abandoned uploads leaves them alone however long they wait (up to a year); cancel the message, or take a file off it while editing
(the list shows each message's files), and they are abandoned again and swept like any unsent upload. The files must be your own
uploads that are not already on a message or another scheduled one; otherwise nothing is scheduled. They do not count toward the
limit of 40 files uploaded but not yet sent.

- It is sent with the checks of that moment: if the author has left the channel, it was archived, or
  the account was deactivated, **nothing is sent** and the message stays in their list marked *Not sent*
  with the reason (they can remove it).
- One that was being sent when the gateway stopped is **not sent again** (it may already have gone
  out); after 10 minutes it is marked *Not sent* so its author can check the channel and decide.
- Two gateways cannot send the same message twice. Up to 50 waiting messages per person. Text only for
  now (no files), and not slash commands.
- `SCHEDULED_MESSAGES=off` turns the job off for a process; `SCHEDULED_MESSAGES_SECONDS` (default 15) is how
  often it looks.

### Reminders

In a message's **⋮ menu → Remind me about this**, choose *In 20 minutes*, *In 1 hour*, *In 3 hours*,
*Tomorrow at 9:00*, *Monday at 9:00*, or **Pick a date and time…** for any moment up to a year ahead (at least a minute away; a time that has passed is refused with a message). At that time the message comes back as a **notification** (the bell,
live if the person is in the app) and a **push** to their devices, saying who wrote it and where.
Waiting reminders are listed, and can be removed, under the clock in the composer → **Scheduled and reminders**.

- Only for a message you can see; one in a conversation you are not in is the same as one that does not exist.
- **Nothing is revealed late:** if the message was deleted, you have left the conversation, or the account is
  no longer active by the time it is due, the reminder is quietly dropped, never delivered.
- One interrupted mid-delivery is tried again (a reminder twice is better than none). Up to 100 waiting per
  person, up to a year ahead. A reminder ignores quiet hours: you asked for that time.
- It is delivered by the same gateway job as scheduled messages (`SCHEDULED_MESSAGES=off` stops both).

**A note to yourself: `/remind`.** Type it in the message box, in plain words, and it is a reminder instead of a message:
`/remind in 2 hours call Anna`, `/remind tomorrow at 9 send the report`, `/remind friday 15:30 pay the invoice`,
`/remind on 2026-12-24 at 10 buy gifts`, `/remind at 5pm stand-up`. Times: *in N minutes/hours/days/weeks* (or *an hour*,
*half an hour*), *today / tonight / tomorrow*, a weekday (always the next one), a date as `YYYY-MM-DD`, and *at 9*, *9:30*,
*5pm*, *noon*. With a day but no time it is 9:00 (tonight is 20:00). A bare number after a day name ("friday 9 reports")
is part of the note unless it has `am`/`pm`, minutes or "at". The time is read in your browser's time zone and the answer
says the exact moment it chose; a time it cannot read is explained, and what you typed is kept. It arrives as a
notification titled *Reminder* (and a push), pointing back at the conversation you typed it in if you are still in it, and
shows in the list as *Note to yourself*. Notes count toward the same limit of 100, up to a year ahead, 500 characters each.
An integration that registers its own `/remind` command takes the name over.

### Custom emoji

In the emoji picker, **Add custom emoji…** takes a name (2–32 lowercase letters, digits or underscores) and a
small PNG, JPEG, WebP or **animated GIF** image (up to 256 KB). Anyone in the workspace can then type `:name:` in a message, or
react with it from the picker's **Custom** section. Up to 500 per workspace.

- Any member may add one; **the person who added it, or an administrator** (permission *Manage workspace settings*)
  may remove it. Removing it also removes every reaction made with it.
- Images are checked by their bytes (never by the name or the type the browser claims), **SVG is refused**
  (it can carry script), and each is **scanned for malware** like any upload. They are served only to members of
  the same workspace, with `nosniff` and a locked-down content policy.
- `:name:` is shown as the image only where the workspace has an emoji by that name; otherwise it stays as typed.
  A time such as `10:30:45` is never mistaken for one. A reaction with `:name:` is refused unless the emoji exists.
- **GIFs** are accepted for emoji only (not for profile photos or logos), recognised by their first bytes like the others, scanned,
  and served as GIFs with the same locked-down headers. A PNG or GIF may declare **at most 512 × 512 pixels**: a small file can claim
  an enormous picture that a browser then allocates memory for, so the size in its header is checked too (JPEG and WebP sizes are not read).
- **Renaming:** the pencil beside an emoji in the same list (the person who added it, or an administrator). Its picture and address stay,
  and **every reaction made with it moves to the new name**. Message text that says the old `:name:` is just text and is not rewritten
  (it shows as typed from then on). A name that is in use is refused. Other people's open screens show the old name on reactions until
  they next load the messages.
- Audit log: `emoji.added`, `emoji.renamed`, `emoji.removed`.

### Sidebar categories

Your own named groups in the sidebar, above **Channels**. Click **New category** at the bottom of the sidebar, or use the
**folder button** in a conversation's header to file it (a channel or a direct message) under a category, move it to another,
or take it out. A category's **⋯ menu** renames it, moves it up or down, or deletes it (what was in it goes back to Channels or
Direct messages). A conversation is in one category at a time and is shown there instead of its usual place.

- **Personal:** nobody else sees them, and they are per workspace. Up to 20, names of 1–40 characters, not repeated (in any case).
- Filing needs a conversation you are in and a category that is yours; a channel you leave drops out of your categories by itself.
- Not done: dragging to reorder or to file (use the menus), and sharing a category with other people.

### Guest accounts

A **guest** is someone from outside the company (a contractor, a client) who gets only the channels they are invited to.
Turn them on under **Administration → System → Guest accounts** (off by default), then **Add person** with the **Guest** role
and name the public channels they may use (leave it empty to add them to channels afterwards, private ones included). A guest
joins **no** channel by default — not even the workspace's default channels.

What makes a guest different is enforced by the server, not by what the screen shows:

- **They see only themselves and the people they share a channel or direct message with.** The company directory, search (by
  name or email), a person's profile and profile photo, and the list of teams are closed to them. Asking about someone outside
  those channels gets the same "not found" as for someone who does not exist.
- **They cannot** start a conversation with someone they cannot see, add people to a channel, or create channels or teams —
  **whatever permissions their role was given.** Members can still message a guest, and the guest then sees them.
- **They get no live "online" notices** about the rest of the company.
- **Only an administrator makes one**, and only while guest accounts are allowed (otherwise creating one, or changing someone's role to
  Guest, is refused). Turning the setting off later does not remove existing guests; it stops new ones being made.
- Changing an existing member into a guest does **not** remove them from the channels they are in — remove them from any they should not keep.
- **Guest invite links:** in **Invite people**, choose **Invite as → Guest**, tick the public channels they may use, and pick how long
  their access lasts (7, 30 or 90 days). The link (and the email, if you give addresses) makes a guest in exactly those channels, never
  the defaults. The count starts when they join, not when the link was made. The role and channels come from the link, never from what
  the person submits. When the time is up (checked every minute by the gateway, and
  sessions are never issued for longer than what is left) the account is deactivated and its sessions end, as if an administrator had
  switched it off; it is recorded in the audit log as `user.access_expired`. An administrator can reinstate it under Administration →
  Users, which also clears the end date (open-ended again). Needs guest accounts allowed, like any guest.
- **End dates by hand:** **Add person** has an optional *Access ends* field (for a guest, or a contractor with any role), and in the
  users list **⋮ → Set / Change access end date…** moves or removes it; the date shows as a badge. The same rules as a guest link
  (at least a minute ahead, up to three years, switched off by the gateway, reinstating clears it). Not for your own account, an
  Owner, or someone at your own level; recorded in the audit log as `user.access_end_set`. It never switches an account back on:
  a deactivated person stays deactivated until reinstated.
- **Guest links into private channels:** under the public list the dialog offers the private channels *you* are in, in a separate
  warned section. Ticking one needs a second box ("anyone who uses this link joins … and can read what is said there"); without it the
  server refuses (`confirm_private`), and it refuses a private channel you are not a member of. The link is tied to its maker: each time
  it is used the guest joins a private channel only if the maker is **still a member** of it (and still an active account), so someone
  who leaves the channel stops the link opening it, and a channel that was public when the link was made but is private now is never
  joined. The join page marks private channels, and the audit entry for the link says `PRIVATE: …`. Up to 10 private channels per link.
- **Keeping a guest to chosen channels (channel limits):** in **Administration → Users**, a guest's menu has **Limit channels…** (then **Change channel limit…**).
  Tick the channels they may be in (public ones, and private ones you are in); from then on **nobody can add them to any other channel**: not an owner, not a
  member of that channel, not a team, not a link. It is enforced in the database (migration `0052`, a check on every way into a channel), so no route, present or
  future, can get around it; the answer is `403 guest_channel_limit`. Direct messages with people they can see are not channels of that kind and still work, and
  an **empty list** keeps them to direct messages only. If they are already in channels that are not on the list, nothing changes until you confirm
  (**Remove them from those channels and save**; the message names the public channels, and only counts private ones you are not in). The badge says
  "Limited to N channels"; unticking the box lifts it. It applies **only to guests**, and goes when someone is given another role. You cannot limit yourself,
  an Owner, or someone at your level or above. A **guest invite link** has the same thing as a box, "Keep them to these channels only": the guest is then limited
  to exactly the channels they joined. Each change is in the audit log as `user.channel_limit_set`. API: `PUT /admin/users/{id}/channel-limit`
  `{channelIds: [...] | null, removeOthers?}`.
- **Keeping a guest to a number of channels (channel cap):** the same dialog has **Allow at most a number of channels**. A guest may then be in at most that many
  public and private channels (direct messages are not counted; **0** keeps them to direct messages only). Once they are in that many, **nobody can add them to
  another**, by any route; it is enforced in the database too (migration `0053`, the same check as the list above, with a lock on the guest so two people adding
  them at the same moment cannot both get in), and the answer is `403 guest_channel_cap`. Leaving a channel makes room. It can be used with the list: a channel
  must then be on the list **and** within the number. A guest who is already in more channels than the number is refused (`409 over_cap`, saying how many to take them
  out of); nobody is removed automatically, because which ones would it be. The badge says "At most N channels". It applies only to guests and goes when someone is
  given another role. A **guest invite link** has "Let them be in at most N channels in all": the guest joins the channels the link names, then is capped; a number
  below the number of channels the link names is refused when you make it. In the audit log as `user.channel_cap_set`. API: `PUT /admin/users/{id}/channel-cap`
  `{maxChannels: N | null}`.
- **When you add a guest directly** (Administration → Users → *Add member*, role Guest): under the channels they are put in there are **Keep them to exactly these channels** and **Allow at most N channels in all**. The account is created and put in the channels named first, and the list and the number are set after that (so they never refuse the guest's own first channels); a number below the channels named is refused before anything is made (`422 cap_below_channels`), and asking for either on a role that is not a guest is refused (`422 not_a_guest`). API: `lockChannels` and `maxChannels` on `POST /admin/users`.

### Link previews

A message that contains a web address shows a small card under it: the site, the page's title and a line about it
(up to three links per message). **The server fetches the page, never the reader's browser**, so the site never learns who is
reading. The address is checked like every other outbound request: public addresses only (judged when the connection is made, so a
name that is re-pointed at an internal address is still refused), at most three redirects with each one checked, only ports 80 and
443, never this app's own address, HTML only, the first 256 KB, four seconds.

- What a page returns is plain text, cut to length and stripped of control and direction-changing characters, and is only ever shown as text.
  **The link is the address written in the message**, never one the page claims for itself.
- The request names a *message*, not an address, so it is not a way to ask the server to fetch an arbitrary URL; only people who can read the
  message can ask. Pages are kept for a day (a failed one for an hour) and shared between everyone, so a busy channel does not mean a busy website.
- **Removing the cards:** the author of a message sees a small ✕ over the cards (on hover) and can remove them from that message
  for everyone; nothing is fetched for it afterwards. Only the author can, through `PUT /messages/{id}/link-previews`
  `{ hidden }` (which can also bring them back). Other people's open screens drop the cards the next time they load the message.
  A message that was edited keeps its choice.
- **The picture** (the page's `og:image`, or Twitter's) is fetched by the server with the same guards, never by the reader's browser:
  PNG, JPEG or WebP only, judged by the file's first bytes and not by what the site says (never SVG, which can carry script, and a file
  that says "PNG" and is not one is refused), at most 512 KB, and passed through the malware scan like an upload (an infected one, or
  one that cannot be scanned when the scanner is set to refuse, is simply not shown). It is kept with the page's text for a day and
  served from this app at `/api/v1/messages/{id}/link-previews/{0-2}/image` for people who can read the message: named by the
  message and the link's position, never by an address. It is served as an image only (`nosniff`, no script allowed), and not at
  all while the author has removed the cards. Any doubt means a card without a picture, not no card.
- `LINK_PREVIEWS=off` turns it all off.

### Legal holds

Administration → System → **Legal holds**. While a hold is active, what it covers cannot be destroyed. A hold covers the whole workspace, chosen channels, or chosen people's messages.

- **Retention** skips held messages, and keeps a thread's first message while any reply in it is held.
- **Editing** a held message keeps the earlier words; **deleting** it hides it from everyone but keeps the words and its files. Deleting a file on a held message is refused (409).
- Holds are placed and released by people with the settings permission, and both are in the audit trail. Releasing returns the content to retention at the next hourly run.
- Not covered: the virus-scan script removes infected files regardless, and a workspace delete (bootstrap only) is not blocked. There is no in-app way to delete an account.
- Up to 50 active holds per workspace. What a hold has kept is in `held_message_versions`; use the Compliance export to get it.

### Compliance export

Administration → System → **Compliance export** downloads every message as newline-delimited JSON (one message per line, oldest first). It covers every channel and direct message, and deleted messages (marked `deletedAt`; a legal hold keeps their words, and earlier versions of edited ones appear under `versions`). Each record has the channel, author name and email, thread root, attachments' names and sizes, and times.

`GET /api/v1/admin/compliance-export?from=2026-01-01&to=2026-02-01&channelId=…&userId=…` does the same from a script (`to` is exclusive; `userId` is the author). It is streamed a page at a time, needs the settings permission, is limited to 10 an hour, and every export is in the audit log as `compliance.exported`. File contents are not included, only their names.

### Data-loss prevention

Administration → System → **Data-loss prevention**. Rules look at message text as it is sent or edited, in every channel and direct message. A rule is a built-in detector (payment card numbers — checked with the Luhn digit, not just "16 digits" — US Social Security numbers, AWS access keys, private keys, API tokens) or a pattern you write, and its action is:

- **Block**: nothing is posted; the sender is told which rule matched (never the matched text) and can fix the message. A scheduled message that trips one fails when it comes due, with that reason.
- **Flag**: it is posted, and the audit log records `dlp.flagged` with the message id and rule name. The matched text is never logged.

Applies to messages, edits, incoming-webhook posts (refused with 422) and in-channel slash-command replies (shown only to the person who ran the command). Custom patterns are regular expressions, case-insensitive, up to 200 characters; nested repetition such as `(a+)+` and backreferences are refused because they can make matching very slow. Up to 50 rules; adding, changing and removing rules is audited.

Not covered: file contents and file names, and messages from before a rule was added.

### Passkey-only accounts

Administration → Users → the row's menu → **Passkey only**. The account's password is refused at sign-in (the reply is the same as for a wrong password) and "Forgot password?" sends it nothing, so a leaked password gets nobody in. The person signs in with their passkey.

- Needs a passkey already (409 otherwise), and is not offered for the Owner, who keeps a password as the way back in. Turning it on signs them out everywhere.
- Their last passkey cannot be removed while it is on. An administrator's "Reset two-factor" removes every factor, so it also switches this off.
- If someone loses every passkey: switch it off ("Allow password again"), then reset their password.
- Their password still confirms sensitive actions in Settings (adding a passkey); only sign-in refuses it. This also applies to directory (LDAP) sign-in for that person.
- `PUT /api/v1/admin/users/{id}/passkey-only` with `{"enabled": true}`; audited as `user.passkey_only_on` / `_off`. Needs the sign-in settings permission.

### File storage on S3

By default uploads (files, avatars, logos, custom emoji) are kept on this server's disk (`STORAGE_DIR`). Set these in `.env` to keep them in S3 instead:

```
S3_BUCKET=helix-data
S3_REGION=eu-west-2            # the bucket's region (default us-east-1)
S3_ACCESS_KEY_ID=…
S3_SECRET_ACCESS_KEY=…
# S3_ENDPOINT=https://blr1.digitaloceanspaces.com   # only for an S3-compatible server (DigitalOcean Spaces: region = its code, e.g. blr1; MinIO, R2)
```

The key needs `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` and `s3:ListBucket` on the bucket (the last one so a missing file reads as "not found", not "forbidden"). Restart the web server and gateway after changing it; with a bucket set but no keys the server refuses to start.

`npm run check-s3` writes, reads and deletes a small test object to prove the settings work. Requests are signed in `server/lib/s3.ts` (AWS Signature V4, no SDK). Files uploaded before you switched stay readable from the old disk; copy them across with `npm run migrate-storage` (a dry run), then `npm run migrate-storage -- --apply` (add `--delete-local` to remove each local file once S3 has it). Antivirus scanning, size limits and who may download a file are unchanged: the app still serves every download itself, so the bucket should stay private (no public access).

### Where a file's bytes are kept, and the folder structure

Whichever of the two storage backends above is in use, every uploaded file (not avatars, logos or
emoji, which keep their own simpler layout) is kept under the same folder shape — on S3's bucket or
under `STORAGE_DIR` on disk, it makes no difference:

```
files/<YYYYMMDD>/teams/<team id, or "none">/channels/<channel id>/users/<uploader id>/<file id>/<file name>
```

A file is scanned and stored the moment it is picked, before the message carrying it is sent — so
which channel (and so which team) it belongs to is not known yet. It is written first under a
placeholder path (`teams/none/channels/pending/users/<uploader>/<file id>/<file name>`), then moved to
its real path above the moment it is actually attached to a message (`server/repo/messages.ts`); a
direct message is a channel here too, so it is grouped the same way, always under `teams/none` since a
direct message belongs to no team. The day folder is the day it was first uploaded, not the day it was
sent, so a file picked late at night and sent after midnight still lands under the earlier date.

**Mounting a second server's storage instead of this one's disk:** when `S3_BUCKET` is not set, every
file simply goes under `STORAGE_DIR` (`./.storage` by default) using the structure above. That path
does not have to be a local disk — mount another machine's storage onto this one (NFS, SSHFS, a SAN
volume, anything the kernel can mount as a folder) and point `STORAGE_DIR` at the mount point:

```
STORAGE_DIR=/mnt/second-server/helix-files
```

then restart `helix-web` and `helix-web2`. Nothing else changes: scanning, the pending-path move, size
limits and the folder structure are all the same, since none of them know or care whether `STORAGE_DIR`
is local or a mount. (The move from the pending path to the final one is a plain file rename, which
works here because both paths are always under the same `STORAGE_DIR` mount — it never has to cross
filesystems.) This is a different thing from the S3 section above, which talks to a storage *service*
over HTTPS rather than a mounted folder; a self-hosted S3-compatible server (MinIO and similar) on a
second machine is also an option, and needs no mount at all — just set `S3_ENDPOINT` to it.

### Inviting people

**Invite people** (app menu) makes a link that expires after 1, 7 or 30 days and
can be used by 1 person, 10, or without limit. Type email addresses into the box
and the link is emailed to each (up to 20 at a time); leave it empty to share the
link yourself. People who already have an account here are listed instead of
emailed, and addresses the mail server rejects are listed so you can send those
by hand. The full link is shown once. Creating invites is limited to 10 an hour
per person. If mail is not set up, asking to email people is refused before any
link is made.

### Teams

A team is a group of people with channels of their own, inside the one fixed
workspace. **Administration → Teams** (owners and administrators) creates teams,
adds members and files channels under them. Access still comes from channel
membership: adding someone to a team puts them in the team's channels, and
removing them takes them out. The sidebar has a team column to filter channels by
team, showing unread counts for the teams you are not looking at.

### The app menu

Click the workspace name at the top left of the chat. The menu lists Channels,
Administration and Integrations (only for people allowed to use them), Invite
people, About and Sign out, with your current place ticked. It appears only in
the chat workspace; Settings and Administration have their own navigation.

### Bar colours

**Settings → Appearance → Bar colours** lets each person choose the colour of the
sidebar and of the top bar separately: the browser's colour picker (any colour), a
box for a hex code, and a row of ready-made colours. The change shows at once on
the page, is saved on the account (so it follows you to other devices), and applies
in light and dark themes alike; "Reset" returns a bar to the theme's own colour.

Everything else is worked out from the one colour (`src/lib/appearance-colors.ts`):
which way the text goes, secondary text, hover and selected states, borders and the
search field, held to WCAG contrast (tested across 680 colours, every hue and
lightness, the worst cases still about 4.5:1 for text). Values are stored as
`#rrggbb` only — the server refuses anything else, since they end up in a style
property — and cached in `localStorage` so a small script in the page head can
restore them before the first paint, with no flash of the default.

### Status and availability

Availability (Online, Away, Do not disturb) and a custom status ("Lunch", with an
emoji and an optional expiry) are separate. Both are set from the profile menu,
saved on the account and shown to colleagues.

### Everything else

Messages, threads, search, notifications, settings and administration are all
built out — message grouping and day dividers, thread panels and a Threads
inbox, full-text search scoped to the caller's channels, mentions, saved items
and drafts, per-user preferences, and a twelve-page admin surface with charts that
follow a validated categorical palette.

---

