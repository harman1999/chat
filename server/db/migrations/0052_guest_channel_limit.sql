-- Per-guest channel limits: a guest can be kept to an exact list of channels. `channel_limit` NULL means no limit (as before);
-- a list (possibly empty) means: the only channels they may ever be in (direct messages are not channels of this kind and are not
-- affected). It is enforced where every way into a channel passes, in the database, so no route, now or later, can add a limited
-- guest to another channel. It applies only while the person has a Guest role.
ALTER TABLE users ADD COLUMN IF NOT EXISTS channel_limit text[];
-- A guest link can make the guest limited to exactly the channels it names.
ALTER TABLE invite_links ADD COLUMN IF NOT EXISTS lock_channels boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION enforce_guest_channel_limit() RETURNS trigger AS $$
DECLARE
  lim text[];
  channel_kind text;
BEGIN
  SELECT u.channel_limit INTO lim
    FROM users u JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id
   WHERE u.id = NEW.user_id AND r.kind = 'guest';
  IF lim IS NULL THEN RETURN NEW; END IF;
  SELECT kind INTO channel_kind FROM channels WHERE id = NEW.channel_id;
  IF channel_kind IN ('dm', 'group_dm') OR NEW.channel_id = ANY (lim) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'this guest is limited to certain channels' USING ERRCODE = 'HX403';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS channel_members_guest_limit ON channel_members;
CREATE TRIGGER channel_members_guest_limit BEFORE INSERT ON channel_members
  FOR EACH ROW EXECUTE FUNCTION enforce_guest_channel_limit();
