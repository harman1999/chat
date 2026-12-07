-- Data-loss prevention: rules that look at message text as it is sent or edited. A rule is a built-in
-- detector (card numbers, keys…) or a pattern the admin wrote, and either blocks the message or lets it
-- through and records that it matched (flag).
CREATE TABLE IF NOT EXISTS dlp_rules (
  id           text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL,
  builtin      text,
  pattern      text,
  action       text NOT NULL CHECK (action IN ('block', 'flag')),
  enabled      boolean NOT NULL DEFAULT true,
  created_by   text REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((builtin IS NULL) <> (pattern IS NULL))
);
CREATE INDEX IF NOT EXISTS dlp_rules_workspace_idx ON dlp_rules (workspace_id) WHERE enabled;
