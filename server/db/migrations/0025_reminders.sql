-- "Remind me about this message": at the time chosen, the person gets a notification (and a push)
-- pointing back at it. Removed once delivered, or if the message is deleted.
CREATE TABLE IF NOT EXISTS reminders (
  id           text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id   text NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  message_id   text NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  remind_at    timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending')),
  claimed_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reminders_due_idx ON reminders (remind_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS reminders_user_idx ON reminders (user_id, remind_at);
