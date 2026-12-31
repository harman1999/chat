-- A card can now be given to more than one person, mirroring board_card_labels.
CREATE TABLE IF NOT EXISTS board_card_assignees (
  card_id text NOT NULL REFERENCES board_cards(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id, user_id)
);
CREATE INDEX IF NOT EXISTS board_card_assignees_user_idx ON board_card_assignees (user_id);

-- Carry over each card's one existing assignee before the column goes away.
INSERT INTO board_card_assignees (card_id, user_id)
SELECT id, assignee_id FROM board_cards WHERE assignee_id IS NOT NULL
ON CONFLICT DO NOTHING;

ALTER TABLE board_cards DROP COLUMN assignee_id;
