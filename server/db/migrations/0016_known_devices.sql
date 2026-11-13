-- Devices an account has signed in from.
--
-- Only a fingerprint of the browser and operating system is kept (a hash), plus a
-- readable label for the email ("Chrome on Windows"). It exists so a sign-in from
-- something new can be pointed out to the person; it is not used to allow or deny
-- anything. The first device is recorded silently, so a new account does not
-- announce itself.

CREATE TABLE IF NOT EXISTS user_devices (
  user_id     text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  label       text NOT NULL,
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, fingerprint)
);
