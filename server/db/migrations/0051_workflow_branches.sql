-- Workflows: "otherwise if" branches. After the main "only if" and before the final "otherwise", up to 5 more branches, each
-- with its own conditions and steps: [{ "conditions": [...], "actions": [...] }, ...]. The first one whose conditions hold is the
-- one done; none of them: the "otherwise" steps (else_actions), if any. A workflow with none behaves exactly as before.
ALTER TABLE workflows ADD COLUMN IF NOT EXISTS branches jsonb NOT NULL DEFAULT '[]'::jsonb;
