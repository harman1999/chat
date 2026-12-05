-- Web Push (the installable web app's notifications).

-- This server's own VAPID key pair, made the first time it is needed. The public key is given to
-- browsers so they will only accept pushes signed by this server; the private key is kept encrypted.
-- One row only.
CREATE TABLE IF NOT EXISTS push_keys (
  id               integer PRIMARY KEY CHECK (id = 1),
  public_key       text NOT NULL,
  private_key_enc  text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- One row per browser or phone a person has turned notifications on for.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id           text PRIMARY KEY,
  user_id      text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Where the push service wants messages sent. Unique: a browser has one subscription, and it
  -- belongs to whoever signed in last.
  endpoint     text NOT NULL UNIQUE,
  p256dh       text NOT NULL,
  auth         text NOT NULL,
  -- "Chrome on Android" and so on, so a person can tell their devices apart.
  label        text NOT NULL DEFAULT '',
  failures     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions (user_id);
