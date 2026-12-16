-- More than one SCIM token per workspace (one for each identity provider, or one to rotate
-- into while the old one is still in use). Each has a label so they can be told apart.
ALTER TABLE scim_tokens ADD COLUMN IF NOT EXISTS id text;
UPDATE scim_tokens SET id = gen_random_uuid()::text WHERE id IS NULL;
ALTER TABLE scim_tokens ALTER COLUMN id SET NOT NULL;
ALTER TABLE scim_tokens ADD COLUMN IF NOT EXISTS label text NOT NULL DEFAULT '';
ALTER TABLE scim_tokens DROP CONSTRAINT IF EXISTS scim_tokens_pkey;
ALTER TABLE scim_tokens ADD PRIMARY KEY (id);
CREATE INDEX IF NOT EXISTS scim_tokens_workspace_idx ON scim_tokens (workspace_id, created_at);
