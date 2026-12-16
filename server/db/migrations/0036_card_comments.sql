-- Comments on board cards. Visible to whoever is in the channel; they go when the card or channel does.
CREATE TABLE IF NOT EXISTS board_card_comments (
  id         text PRIMARY KEY,
  card_id    text NOT NULL REFERENCES board_cards(id) ON DELETE CASCADE,
  channel_id text NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  author_id  text REFERENCES users(id) ON DELETE SET NULL,
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS board_card_comments_card_idx ON board_card_comments (card_id, created_at);
