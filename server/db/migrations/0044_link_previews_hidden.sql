-- The author removed the link cards from this message. The cards are not stored per message (they come
-- from a shared cache of pages), so this is one flag on the message: nothing is fetched or shown for it.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS link_previews_hidden boolean NOT NULL DEFAULT false;
