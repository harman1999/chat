-- SAML 2.0 single sign-on, alongside OpenID Connect (sso_providers).
--
-- One identity provider per workspace. There is no secret to keep: the provider's
-- *public* signing certificate(s) are what responses are checked against (up to three, so a
-- certificate can be rotated without an outage). People are linked by the provider's
-- stable name for them in `sso_identities`, the same table OpenID Connect uses.

CREATE TABLE IF NOT EXISTS saml_providers (
  workspace_id    text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  enabled         boolean NOT NULL DEFAULT false,
  label           text NOT NULL DEFAULT 'Single sign-on',
  idp_entity_id   text NOT NULL,
  sso_url         text NOT NULL,
  idp_certs       text[] NOT NULL,
  email_attribute text NOT NULL DEFAULT 'email',
  name_attribute  text,
  allowed_domains text[] NOT NULL DEFAULT '{}',
  auto_create     boolean NOT NULL DEFAULT false,
  enforced        boolean NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
