-- 待决策的来源：区分「有要用户决定的问题」与「任务没做完、故意保持打开」。
-- 只加可选标记，不新增状态；取值由领域 schema 约束，未标注时保持 NULL。
ALTER TABLE run_progress ADD COLUMN awaiting_kind TEXT;
