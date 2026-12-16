-- Groups pushed by an identity provider over SCIM. A SCIM group IS a team (its members are the team's
-- members, so joining puts someone in the team's channels); this table marks which teams the provider
-- owns, so it can never see or change a team that people made by hand.
CREATE TABLE IF NOT EXISTS scim_groups (
  team_id      text PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  external_id  text,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS scim_groups_external_idx ON scim_groups (workspace_id, external_id) WHERE external_id IS NOT NULL;
