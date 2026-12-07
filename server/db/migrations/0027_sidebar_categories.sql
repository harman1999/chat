-- Sidebar categories: a person's own named groups for the channels and direct messages in their
-- sidebar. Personal (nobody else sees them) and per workspace. A conversation is in at most one
-- category; deleting a category puts its conversations back where they were.
CREATE TABLE IF NOT EXISTS sidebar_categories (
  id           text PRIMARY KEY,
  user_id      text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  position     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sidebar_categories_name_idx ON sidebar_categories (user_id, workspace_id, lower(name));

CREATE TABLE IF NOT EXISTS sidebar_category_channels (
  user_id     text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id  text NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  category_id text NOT NULL REFERENCES sidebar_categories(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, channel_id)
);
CREATE INDEX IF NOT EXISTS sidebar_category_channels_category_idx ON sidebar_category_channels (category_id);
