-- A guest link may also name PRIVATE channels, on purpose, one by one. They are kept apart from the public ones:
-- a channel id in `channel_ids` that later becomes private is still not joined (only public ones are, by name), and
-- a channel in `private_channel_ids` is joined only while the person who made the link is still a member of it.
ALTER TABLE invite_links ADD COLUMN IF NOT EXISTS private_channel_ids text[] NOT NULL DEFAULT '{}';
