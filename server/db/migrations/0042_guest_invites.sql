-- Guest invite links, and guest access that ends by itself.
--
-- An invite link can now make a GUEST rather than a member: someone from outside the company who gets
-- only the named public channels, and whose access ends a fixed number of days after they join. The
-- role is chosen by the server from `guest` (never supplied by whoever opens the link), and a link can
-- only be made while the workspace allows guest accounts.
ALTER TABLE invite_links
  ADD COLUMN IF NOT EXISTS guest        boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS channel_ids  text[]  NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS access_days  integer CHECK (access_days IS NULL OR access_days BETWEEN 1 AND 365);

-- When this account stops working. NULL for everyone whose access does not end. A job in the gateway
-- deactivates the account (and ends its sessions) when the time comes; a session is also never issued
-- for longer than what is left.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS access_expires_at timestamptz;

CREATE INDEX IF NOT EXISTS users_access_expiry_idx ON users (access_expires_at) WHERE access_expires_at IS NOT NULL;
