-- A legal hold: while one is active, what it covers cannot be destroyed, whatever retention or a person
-- says. Scope is the whole workspace, a list of channels, or a list of people (their messages).
CREATE TABLE IF NOT EXISTS legal_holds (
  id           text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL,
  reason       text NOT NULL DEFAULT '',
  scope        text NOT NULL CHECK (scope IN ('workspace', 'channels', 'users')),
  channel_ids  text[] NOT NULL DEFAULT '{}',
  user_ids     text[] NOT NULL DEFAULT '{}',
  created_by   text REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  released_at  timestamptz,
  released_by  text REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS legal_holds_active_idx ON legal_holds (workspace_id) WHERE released_at IS NULL;

-- What a held message said before it was edited or deleted. Reads never show these; only the hold's
-- export would.
CREATE TABLE IF NOT EXISTS held_message_versions (
  id         text PRIMARY KEY,
  message_id text NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  body       text NOT NULL,
  reason     text NOT NULL CHECK (reason IN ('edited', 'deleted')),
  saved_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS held_message_versions_idx ON held_message_versions (message_id, saved_at);
