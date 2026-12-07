-- Custom emoji: a small image a workspace's members can use as :name: in messages and as a reaction.
-- Images are stored like logos (checked by their bytes, scanned for malware); SVG is never accepted.
CREATE TABLE IF NOT EXISTS custom_emoji (
  id           text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (name ~ '^[a-z0-9_]{2,32}$'),
  storage_key  text NOT NULL,
  mime         text NOT NULL,
  created_by   text REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, name)
);
