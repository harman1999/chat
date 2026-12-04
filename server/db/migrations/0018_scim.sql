-- SCIM 2.0 provisioning: an identity provider (Okta, Microsoft Entra ID, OneLogin…)
-- creates, updates and deactivates people here automatically.
--
-- The provider authenticates with one long-lived bearer token per workspace. Like every
-- other credential it is a random 256-bit value of which only the SHA-256 is stored; the
-- plaintext is shown once, when it is made. Making a new one replaces the old.

CREATE TABLE IF NOT EXISTS scim_tokens (
  workspace_id text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  prefix       text NOT NULL,
  created_by   text REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

-- The provider's own id for a person (SCIM `externalId`), used to find them again.
-- Unique within a workspace when present.
ALTER TABLE users ADD COLUMN IF NOT EXISTS external_id text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS users_external_id_idx ON users (workspace_id, external_id) WHERE external_id IS NOT NULL;
