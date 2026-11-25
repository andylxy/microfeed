-- 0219_schema_pi_agent_preset.sql
--
-- ADR-0096：Pi 多 agent 会话身份。新增全站共享的 agent 预设表 + 第 10 个权限页的两枚码。
--
-- ## 两件事
-- 1. `pi_agent_preset`：超管配置的 agent 定义（人设 + 工具名 JSON + 启停）。**无 owner_user_id**
--    ——全站一份，普通用户只能选用；会话侧存配置快照（pi.agent 文档），不回读本表，
--    因此软删预设不产生悬垂引用。
-- 2. 两枚权限码挂到 group_pi 下的新 page 节点，沿用 0206 的 9 页范式（第 10 页）。
--
-- ## 工具名
-- `tool_names` 存 JSON 字符串数组，写入侧在 handler 用 Zod 对
-- PI_TOOL_NAMES(21) ∪ PI_EXECUTOR_TOOL_NAMES(5) = 22 个唯一名做正面清单校验；
-- 装配侧必须按 name 从 registry.snapshot().tools() 映射成 ToolRegistration 对象
-- 才能传给 configure()——SDK 的 names() 取 item.name，传字符串会得到 [undefined]。
--
-- ## 索引
-- 列表按启用态 + 名称排序，走 (enabled, deleted_at, name) 复合索引；全站数据量小（超管手工配），
-- 名称检索精确等值，不用中缀通配。
--
-- rollback:
--   DELETE FROM ext_role_permissions WHERE permission_id IN
--     ('p_content_pi_agents_read','p_content_pi_agents_manage');
--   DELETE FROM ext_permission_nodes WHERE code IN
--     ('page_pi_agents','content:pi-agents:read','content:pi-agents:manage');
--   DELETE FROM ext_permissions WHERE code IN
--     ('content:pi-agents:read','content:pi-agents:manage');
--   DROP TABLE IF EXISTS pi_agent_preset;

CREATE TABLE IF NOT EXISTS pi_agent_preset (
  id            VARCHAR(11) PRIMARY KEY,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  instructions  TEXT NOT NULL,
  tool_names    TEXT NOT NULL DEFAULT '[]',
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT
);

CREATE INDEX IF NOT EXISTS pi_agent_preset_listing
  ON pi_agent_preset (enabled, deleted_at, name);

INSERT OR IGNORE INTO ext_permissions (id, code, name)
VALUES
  ('p_content_pi_agents_read', 'content:pi-agents:read', 'Pi Agent 查看'),
  ('p_content_pi_agents_manage', 'content:pi-agents:manage', 'Pi Agent 维护');

INSERT OR IGNORE INTO ext_permission_nodes
  (id, code, kind, parent_code, sort, audience, path, entry_code, permission_code, name_zh, name_en, icon, i18n_key, is_visible, source, created_at_ms)
VALUES
  ('pn_pi_agents', 'page_pi_agents', 'page', 'group_pi', 10, 'desktop', 'pi/agents', 'content:pi-agents:read', NULL, 'Agent 管理', 'Agents', 'blocks', 'menu.item.pi_agents', 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_agents_read', 'content:pi-agents:read', 'code', 'page_pi_agents', 0, 'desktop', NULL, NULL, 'content:pi-agents:read', NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_agents_manage', 'content:pi-agents:manage', 'code', 'page_pi_agents', 1, 'desktop', NULL, NULL, 'content:pi-agents:manage', NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000);
