-- External shared channels: a channel that belongs to one workspace (the host) and is also open to
-- people of another workspace (the partner) once the partner's administrator accepts. The channel
-- stays in the host workspace; the partner's people are ordinary members of it, added by their own
-- side, and lose access the moment either side ends the share.
CREATE TABLE IF NOT EXISTS channel_shares (
  id                    text PRIMARY KEY,
  channel_id            text        NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  host_workspace_id     text        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  partner_workspace_id  text        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  status                text        NOT NULL DEFAULT 'pending'
                                    CHECK (status IN ('pending', 'active', 'declined', 'revoked')),
  invited_by            text        REFERENCES users(id) ON DELETE SET NULL,
  responded_by          text        REFERENCES users(id) ON DELETE SET NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  responded_at          timestamptz,
  UNIQUE (channel_id, partner_workspace_id),
  CHECK (host_workspace_id <> partner_workspace_id)
);
CREATE INDEX IF NOT EXISTS channel_shares_partner_idx ON channel_shares (partner_workspace_id, status);
CREATE INDEX IF NOT EXISTS channel_shares_host_idx ON channel_shares (host_workspace_id, status);
