-- 删除「待决策」状态：awaitingKind 只用于把 Run 送进 awaiting_decision 队列，
-- 而需要用户回答的问题应当直接在对话里问，不再在 Run 上留状态。
ALTER TABLE run_progress DROP COLUMN awaiting_kind;
