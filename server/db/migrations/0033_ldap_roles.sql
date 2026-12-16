-- LDAP group -> role mapping. `group_base` is where to look for the groups a person belongs to;
-- `role_mappings` is a list of { group: <the group's DN>, roleId }; `default_role_id` is the role for
-- people in none of the mapped groups (null: leave their role as it is).
ALTER TABLE ldap_providers ADD COLUMN IF NOT EXISTS group_base text;
ALTER TABLE ldap_providers ADD COLUMN IF NOT EXISTS role_mappings jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE ldap_providers ADD COLUMN IF NOT EXISTS default_role_id text;
