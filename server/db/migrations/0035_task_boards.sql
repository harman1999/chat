-- Task boards: one board per channel (made the first time it is opened), with columns and cards.
-- Whoever is in the channel can see and change it; deleting the channel deletes the board.
CREATE TABLE IF NOT EXISTS board_columns (
  id         text PRIMARY KEY,
  channel_id text NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  position   integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS board_columns_channel_idx ON board_columns (channel_id, position);

CREATE TABLE IF NOT EXISTS board_cards (
  id          text PRIMARY KEY,
  column_id   text NOT NULL REFERENCES board_columns(id) ON DELETE CASCADE,
  channel_id  text NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  title       text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  assignee_id text REFERENCES users(id) ON DELETE SET NULL,
  due_date    date,
  position    integer NOT NULL DEFAULT 0,
  created_by  text REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS board_cards_column_idx ON board_cards (column_id, position);
CREATE INDEX IF NOT EXISTS board_cards_channel_idx ON board_cards (channel_id);
