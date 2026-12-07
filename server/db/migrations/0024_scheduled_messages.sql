-- Messages written now and sent later, by the gateway's scheduled job. A row is removed once it
-- has been sent; one that could not be sent (the person left the channel, it was archived, they
-- were deactivated…) stays, marked failed with the reason, so its author can see what happened.
CREATE TABLE IF NOT EXISTS scheduled_messages (
  id             text PRIMARY KEY,
  workspace_id   text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id     text NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  author_id      text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body           text NOT NULL,
  thread_root_id text REFERENCES messages(id) ON DELETE CASCADE,
  send_at        timestamptz NOT NULL,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'failed')),
  claimed_at     timestamptz,
  failure        text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scheduled_messages_due_idx ON scheduled_messages (send_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS scheduled_messages_author_idx ON scheduled_messages (author_id, send_at);
