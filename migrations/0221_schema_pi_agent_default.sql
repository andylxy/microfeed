-- 0221_schema_pi_agent_default.sql
--
-- ADR-0098：Pi 默认 agent 做成「全局默认指针」，会话身份改 5 个专用列。
--
-- 三件事：
-- 1. `pi_agent_preset` 加 `default_key`：值为 'default' 的行即全局默认，其余行 NULL。
--    用**全量唯一索引**而不是「布尔列 + `WHERE is_default = 1` 部分唯一索引」——带绑定
--    参数的查询无法让 SQLite 证明蕴含部分索引谓词，EQP 会退化成 SCAN（2026-11-24 在
--    `pi_task.ext3` 幂等键上实测过）。唯一索引放行多个 NULL，所以无默认时全表都是 NULL。
-- 2. `pi_session` 加 5 个专用列存会话身份，`ext1` 归还给备用列用途。
-- 3. 存量搬迁：ADR-0096 把切换记录写成 `ext1` 的单值 JSON（5 键），按 `json_valid` 抽到
--    新列后把 `ext1` 置 NULL。不可解析的 `ext1` 原样留下，不猜内容。
--
-- 默认行不预置：无 default_key 行时读侧回落代码内置默认（底座 SYSTEM_PROMPT + 21 工具），
-- 与迁移前的行为一致，因此存量站点升级后默认助手能做什么不会变。
--
-- 时间口径：`agent_switched_at` 由应用层 nowIso() 写（T19），SQL 里不写时间。
--
-- rollback:
--   ALTER TABLE pi_session DROP COLUMN agent_switched_at;
--   ALTER TABLE pi_session DROP COLUMN agent_from_preset_name;
--   ALTER TABLE pi_session DROP COLUMN agent_from_preset_id;
--   ALTER TABLE pi_session DROP COLUMN agent_preset_name;
--   ALTER TABLE pi_session DROP COLUMN agent_preset_id;
--   DROP INDEX IF EXISTS pi_agent_preset_default_key;
--   ALTER TABLE pi_agent_preset DROP COLUMN default_key;
--   注意：ext1 的搬迁不可逆，回滚后切换记录只剩备份。

ALTER TABLE pi_agent_preset ADD COLUMN default_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS pi_agent_preset_default_key
  ON pi_agent_preset (default_key);

ALTER TABLE pi_session ADD COLUMN agent_preset_id TEXT;
ALTER TABLE pi_session ADD COLUMN agent_preset_name TEXT;
ALTER TABLE pi_session ADD COLUMN agent_from_preset_id TEXT;
ALTER TABLE pi_session ADD COLUMN agent_from_preset_name TEXT;
ALTER TABLE pi_session ADD COLUMN agent_switched_at TEXT;

UPDATE pi_session
SET
  agent_preset_id = json_extract(ext1, '$.presetId'),
  agent_preset_name = json_extract(ext1, '$.presetName'),
  agent_from_preset_id = json_extract(ext1, '$.fromPresetId'),
  agent_from_preset_name = json_extract(ext1, '$.fromPresetName'),
  agent_switched_at = json_extract(ext1, '$.switchedAt')
WHERE ext1 IS NOT NULL AND ext1 <> '' AND json_valid(ext1) = 1;

UPDATE pi_session
SET ext1 = NULL
WHERE ext1 IS NOT NULL AND ext1 <> '' AND json_valid(ext1) = 1;
