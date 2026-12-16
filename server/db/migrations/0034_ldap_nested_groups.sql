-- Follow groups inside groups when reading someone's groups for role mapping (off unless an administrator turns it on).
ALTER TABLE ldap_providers ADD COLUMN IF NOT EXISTS nested_groups boolean NOT NULL DEFAULT false;
