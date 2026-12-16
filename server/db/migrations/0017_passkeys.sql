-- Passkeys (WebAuthn): a key pair kept on the person's device, used instead of — or
-- as the second step after — a password.
--
-- Only the PUBLIC key is stored, so a copy of this table lets nobody sign in as anyone.
-- `id` is the credential id the authenticator chose (globally unique). `counter` is the
-- signature counter the device reports; a response whose counter does not move forward
-- is a sign of a cloned key and is refused (devices that always report 0 are exempt).
-- Which accounts have one counts toward "two-factor is on" (see server/repo/twoFactor.ts).

CREATE TABLE IF NOT EXISTS user_passkeys (
  id           text PRIMARY KEY,
  user_id      text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key   bytea NOT NULL,
  counter      bigint NOT NULL DEFAULT 0,
  transports   text[] NOT NULL DEFAULT '{}',
  device_type  text NOT NULL DEFAULT 'singleDevice',
  backed_up    boolean NOT NULL DEFAULT false,
  name         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

CREATE INDEX IF NOT EXISTS user_passkeys_user_idx ON user_passkeys (user_id);
