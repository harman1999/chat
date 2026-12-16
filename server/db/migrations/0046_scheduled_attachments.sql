-- Files waiting on a scheduled message. A file is stored when it is uploaded and attached to a message when
-- that is sent; until then it has no message, and the sweep of abandoned uploads removes it after a day. A
-- scheduled message can wait a year, so its files are marked as spoken for. When the scheduled message goes
-- (sent: the files are on the new message by then; cancelled: they are abandoned again) the mark clears
-- itself, and the sweep takes whatever is left over.
ALTER TABLE attachments
  ADD COLUMN IF NOT EXISTS scheduled_message_id text REFERENCES scheduled_messages(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS attachments_scheduled_idx ON attachments (scheduled_message_id) WHERE scheduled_message_id IS NOT NULL;
