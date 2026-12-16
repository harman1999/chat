-- Workflows: "only if" conditions, and a queue of channel joins for the "someone joins" trigger.
ALTER TABLE workflows ADD COLUMN IF NOT EXISTS conditions jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Someone becomes a member of a channel, by any route (added by a person, an invite, a team, the directory sync, a new
-- account): a trigger on the table notes it, so no code path can forget to. It is noted only while an enabled
-- "someone joins" workflow waits on that channel, so the queue stays empty for everyone else. The gateway drains it.
CREATE TABLE IF NOT EXISTS workflow_joins (
  id         bigserial PRIMARY KEY,
  channel_id text        NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id    text        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at  timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION queue_workflow_join() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM workflows w
              WHERE w.enabled AND w.trigger->>'type' = 'member_joined' AND w.trigger->>'channelId' = NEW.channel_id) THEN
    INSERT INTO workflow_joins (channel_id, user_id) VALUES (NEW.channel_id, NEW.user_id);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS channel_members_workflow_join ON channel_members;
CREATE TRIGGER channel_members_workflow_join AFTER INSERT ON channel_members
  FOR EACH ROW EXECUTE FUNCTION queue_workflow_join();
