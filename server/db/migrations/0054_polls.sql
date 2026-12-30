-- A poll is its own message kind: the question is the message's own body (so it is scanned,
-- searched and moderated like any other text), and the options/votes live alongside it here.
ALTER TABLE messages DROP CONSTRAINT messages_kind_check;
ALTER TABLE messages ADD CONSTRAINT messages_kind_check
  CHECK (kind IN ('text', 'system_join', 'system_leave', 'system_topic', 'poll'));

CREATE TABLE IF NOT EXISTS polls (
  message_id text        PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  closes_at  timestamptz,
  -- Closes once this many votes are cast in total, in addition to (or instead of) a time.
  max_votes  integer     CHECK (max_votes IS NULL OR max_votes BETWEEN 1 AND 100000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS poll_options (
  id         text    PRIMARY KEY,
  message_id text    NOT NULL REFERENCES polls(message_id) ON DELETE CASCADE,
  text       text    NOT NULL CHECK (char_length(text) BETWEEN 1 AND 200),
  position   integer NOT NULL
);
CREATE INDEX IF NOT EXISTS poll_options_message_idx ON poll_options (message_id, position);

CREATE TABLE IF NOT EXISTS poll_votes (
  message_id text        NOT NULL REFERENCES polls(message_id) ON DELETE CASCADE,
  option_id  text        NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
  user_id    text        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- One vote per person per poll: single-select. Re-voting changes which option this row points at.
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS poll_votes_option_idx ON poll_votes (option_id);
