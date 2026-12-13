-- A number as well as a list: a guest may be kept to at most N channels (`channel_cap`). NULL means no cap; 0 keeps them to direct
-- messages. It counts the public and private channels they are in; direct messages are not counted and are never refused. Like the
-- exact list (0052) it is enforced in the database, where every way into a channel passes, and applies only while the person has a
-- Guest role. Both can be set: a channel must then be on the list AND within the number.
ALTER TABLE users ADD COLUMN IF NOT EXISTS channel_cap integer CHECK (channel_cap IS NULL OR (channel_cap >= 0 AND channel_cap <= 100));
-- A guest link can say how many channels its guest may end up in.
ALTER TABLE invite_links ADD COLUMN IF NOT EXISTS max_channels integer CHECK (max_channels IS NULL OR (max_channels >= 1 AND max_channels <= 100));

CREATE OR REPLACE FUNCTION enforce_guest_channel_limit() RETURNS trigger AS $$
DECLARE
  lim text[];
  cap integer;
  channel_kind text;
  held integer;
BEGIN
  -- FOR UPDATE: two people adding the same guest at the same moment are taken one after the other, so the count below is true.
  SELECT u.channel_limit, u.channel_cap INTO lim, cap
    FROM users u JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id
   WHERE u.id = NEW.user_id AND r.kind = 'guest'
     FOR UPDATE OF u;
  IF NOT FOUND OR (lim IS NULL AND cap IS NULL) THEN RETURN NEW; END IF;
  SELECT kind INTO channel_kind FROM channels WHERE id = NEW.channel_id;
  IF channel_kind IN ('dm', 'group_dm') THEN RETURN NEW; END IF;
  IF lim IS NOT NULL AND NOT (NEW.channel_id = ANY (lim)) THEN
    RAISE EXCEPTION 'this guest is limited to certain channels' USING ERRCODE = 'HX403';
  END IF;
  IF cap IS NOT NULL THEN
    SELECT count(*) INTO held
      FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
     WHERE cm.user_id = NEW.user_id AND c.kind NOT IN ('dm', 'group_dm');
    IF held >= cap THEN
      RAISE EXCEPTION 'this guest is already in as many channels as they are allowed' USING ERRCODE = 'HX404';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
