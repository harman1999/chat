-- The picture a page names for itself (og:image), fetched by the server, checked and kept with the page's
-- text so readers never contact the linked site. Small by construction (capped at 512 KB when fetched);
-- removed with the rest of the entry when it is pruned.
ALTER TABLE link_previews ADD COLUMN IF NOT EXISTS image bytea;
ALTER TABLE link_previews ADD COLUMN IF NOT EXISTS image_mime text;
