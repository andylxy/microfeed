-- 0222_data_pi_default_agent_row.sql
--
-- ADR-0099：把「默认助手」从代码合成的只读条目改成一条真实预设行，让管理员能改它的
-- 人设附加段与工具子集；只保留「不能停用、不能删除」两条限制。
--
-- ## 为什么加 tool_scope
-- 默认行的工具应当「跟随 registry 的全量名单」——新增工具时它自动获得，不必改库。
-- `tool_names` 是 `NOT NULL DEFAULT '[]'`（0219），写 NULL 需要重建表；改用魔法值
-- （如 `'*'`）又要读侧特判、写入侧绕开白名单。加一列显式表达作用域最省：
--   `tool_scope = 'all'`    → 忽略 `tool_names`，取 registry 当前全量名单；
--   `tool_scope = 'custom'` → 用 `tool_names` 的显式 JSON 数组（含 `'[]'` 零工具）。
-- 存量行全部落到 'custom'，与本迁移前行为一致。
--
-- ## 默认行
-- 已有 `default_key = 'default'` 行的站点跳过，不覆盖运营已设的默认。判断不带
-- `deleted_at` 条件：唯一索引是全量唯一，软删行仍占着槽位，再插会撞索引。
--
-- 人设附加段写空串：底座 `SYSTEM_PROMPT` 走 extension section，预设的 instructions
-- 只作为叠加段（ADR-0096 D3），空串即「只用底座」。
--
-- 时间口径：`created_at` / `updated_at` 是本项目域，写 T19（UTC，19 字符定长）。
--
-- rollback:
--   DELETE FROM pi_agent_preset WHERE id = 'pi-default';
--   ALTER TABLE pi_agent_preset DROP COLUMN tool_scope;

ALTER TABLE pi_agent_preset ADD COLUMN tool_scope TEXT NOT NULL DEFAULT 'custom';

INSERT INTO pi_agent_preset
  (id, name, description, instructions, tool_names, tool_scope, default_key,
   enabled, created_at, updated_at)
SELECT
  'pi-default',
  '默认助手',
  '',
  '',
  '[]',
  'all',
  'default',
  1,
  strftime('%Y-%m-%d %H:%M:%S', 'now'),
  strftime('%Y-%m-%d %H:%M:%S', 'now')
WHERE NOT EXISTS (
  SELECT 1 FROM pi_agent_preset WHERE default_key = 'default'
);
