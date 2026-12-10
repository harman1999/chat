-- Free-text reminders ("/remind tomorrow at 9 send the report"): a reminder that is not about a message,
-- only a note the person wrote to themselves. It may remember the conversation it was typed in (so the
-- notice can take them back), but does not need one.
ALTER TABLE reminders ALTER COLUMN message_id DROP NOT NULL;
ALTER TABLE reminders ALTER COLUMN channel_id DROP NOT NULL;
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500);
ALTER TABLE reminders ADD CONSTRAINT reminders_has_target CHECK (message_id IS NOT NULL OR note IS NOT NULL);
