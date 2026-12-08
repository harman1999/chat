-- Workflows: "when this happens in a channel, do these things". A trigger (a keyword in a message, or a
-- board card moved to a column) and a list of actions (post a message, add a card). Actions are done as
-- the person who made the workflow, so they can only reach channels that person is in.
CREATE TABLE IF NOT EXISTS workflows (
  id           text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  enabled      boolean NOT NULL DEFAULT true,
  trigger      jsonb NOT NULL,
  actions      jsonb NOT NULL,
  created_by   text REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workflows_lookup_idx ON workflows (workspace_id, (trigger->>'type'), (trigger->>'channelId')) WHERE enabled;

CREATE TABLE IF NOT EXISTS workflow_runs (
  id          text PRIMARY KEY,
  workflow_id text NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  status      text NOT NULL CHECK (status IN ('ok','failed','skipped')),
  detail      text NOT NULL DEFAULT '',
  ran_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workflow_runs_idx ON workflow_runs (workflow_id, ran_at DESC);
