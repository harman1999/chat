-- An account that can sign in only with a passkey: its password is never accepted at sign-in.
ALTER TABLE users ADD COLUMN IF NOT EXISTS passkey_only boolean NOT NULL DEFAULT false;
