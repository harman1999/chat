-- Card labels (a small, reusable set per board) and a per-card checklist.
CREATE TABLE IF NOT EXISTS board_labels (
  id         text PRIMARY KEY,
  channel_id text NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  color      text NOT NULL CHECK (color IN ('red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray')),
  position   integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS board_labels_channel_idx ON board_labels (channel_id, position);

CREATE TABLE IF NOT EXISTS board_card_labels (
  card_id  text NOT NULL REFERENCES board_cards(id) ON DELETE CASCADE,
  label_id text NOT NULL REFERENCES board_labels(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id, label_id)
);
CREATE INDEX IF NOT EXISTS board_card_labels_label_idx ON board_card_labels (label_id);

CREATE TABLE IF NOT EXISTS board_checklist_items (
  id         text PRIMARY KEY,
  card_id    text NOT NULL REFERENCES board_cards(id) ON DELETE CASCADE,
  channel_id text NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  text       text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 200),
  is_done    boolean NOT NULL DEFAULT false,
  position   integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS board_checklist_items_card_idx ON board_checklist_items (card_id, position);
