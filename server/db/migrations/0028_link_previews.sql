-- What a page said about itself (its title and description), kept so a link shared in a busy channel is
-- fetched once rather than once per viewer. `found = false` remembers "nothing useful there" for a while,
-- so a dead or private page is not asked again on every view.
CREATE TABLE IF NOT EXISTS link_previews (
  url_hash    text PRIMARY KEY,
  url         text NOT NULL,
  found       boolean NOT NULL,
  title       text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  site_name   text NOT NULL DEFAULT '',
  fetched_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS link_previews_fetched_idx ON link_previews (fetched_at);
