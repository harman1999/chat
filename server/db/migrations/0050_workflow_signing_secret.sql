-- A workflow with a "send to a web address" step signs what it sends, so the receiver can tell it came from here
-- (the same signature as outgoing webhooks). The secret has to be known to sign with, so it is kept encrypted, and
-- shown once when it is made. NULL: nothing to sign (no such step), or a workflow from before this existed (unsigned
-- until a new secret is made).
ALTER TABLE workflows ADD COLUMN IF NOT EXISTS signing_secret_enc text;
