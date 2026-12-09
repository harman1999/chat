-- Notifications for the native phone apps (iOS and Android, via Firebase Cloud Messaging). A web browser's
-- subscription lives in push_subscriptions; a phone app's device token lives here.
CREATE TABLE IF NOT EXISTS device_tokens (
  id           text PRIMARY KEY,
  user_id      text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform     text NOT NULL CHECK (platform IN ('android', 'ios')),
  -- Unique: a phone has one token, and it belongs to whoever signed in on it last.
  token        text NOT NULL UNIQUE,
  label        text NOT NULL DEFAULT '',
  failures     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS device_tokens_user_idx ON device_tokens (user_id);
