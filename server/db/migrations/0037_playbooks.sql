-- Playbooks: a named, reusable list of steps. Running one in a channel adds a card per step to its board.
CREATE TABLE IF NOT EXISTS playbooks (
  id           text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  steps        jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by   text REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS playbooks_name_idx ON playbooks (workspace_id, lower(name));
