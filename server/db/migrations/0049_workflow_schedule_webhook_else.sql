-- Workflows: "otherwise" steps, a schedule, and a webhook of its own.
--
-- else_actions: steps done when the trigger fired but the "only if" conditions did not hold.
-- next_run_at:  for a schedule trigger, when it next runs. NULL means "work it out" (the gateway does, without running
--               anything), which is what saving, switching on or changing a workflow sets it to.
-- webhook_*:    for a webhook trigger, the hash of its secret URL (shown once) and the start of it to recognise it by.
ALTER TABLE workflows
  ADD COLUMN IF NOT EXISTS else_actions   jsonb       NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS next_run_at    timestamptz,
  ADD COLUMN IF NOT EXISTS webhook_hash   text,
  ADD COLUMN IF NOT EXISTS webhook_prefix text;

CREATE UNIQUE INDEX IF NOT EXISTS workflows_webhook_hash_idx ON workflows (webhook_hash) WHERE webhook_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS workflows_schedule_idx ON workflows (next_run_at) WHERE enabled AND trigger->>'type' = 'schedule';
