-- 常驻只影响超时处理，既有 Run 默认继续按原规则计时。
ALTER TABLE runs ADD COLUMN keep_open INTEGER NOT NULL DEFAULT 0 CHECK (keep_open IN (0, 1));
