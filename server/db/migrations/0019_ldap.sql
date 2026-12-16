-- LDAP / Active Directory sign-in.
--
-- One directory per workspace. People sign in with their directory password, which is
-- checked by the directory itself (a bind as that person) and never stored here. The one
-- secret kept is the service account's password, which has to be read back to search the
-- directory, so it is encrypted (AES-GCM), not hashed — like the single sign-on client secret.
--
-- `enforced` turns off local passwords for everyone but the owner; `auto_create` makes an
-- account for someone the directory vouches for and Helix has not met. `session_hours`
-- bounds how long a directory-managed sign-in lasts, so that someone removed from the
-- directory loses access within that time (the directory is only asked at sign-in).

CREATE TABLE IF NOT EXISTS ldap_providers (
  workspace_id        text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  enabled             boolean NOT NULL DEFAULT false,
  enforced            boolean NOT NULL DEFAULT false,
  auto_create         boolean NOT NULL DEFAULT false,
  url                 text NOT NULL,
  start_tls           boolean NOT NULL DEFAULT false,
  ca_pem              text,
  bind_dn             text NOT NULL,
  bind_password_enc   text NOT NULL,
  user_base           text NOT NULL,
  user_filter         text NOT NULL,
  email_attribute     text NOT NULL DEFAULT 'mail',
  name_attribute      text NOT NULL DEFAULT 'cn',
  title_attribute     text,
  department_attribute text,
  session_hours       integer NOT NULL DEFAULT 24 CHECK (session_hours BETWEEN 1 AND 720),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Where an account's password is checked: 'password' (here) or 'ldap' (the directory).
ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_source text NOT NULL DEFAULT 'password';
