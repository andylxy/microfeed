-- 0226_data_pi_tools_page.sql
--
-- Pi 工具全局启停放独立第 12 个 Pi 子页 `pi/tools`（用户 2026-11-26 拍板「参考
-- base-persona 独立管理」）。工具是全站系统级配置（禁用后所有 agent 都见不到），与
-- 「每条 agent 预设 CRUD」职责不同，独立成页避免混进 agents 页让人误以为工具隶属某条预设。
--
-- 照 ADR-0078 的 Pi 子页同款接法：插一个 `page_pi_<x>` 节点挂 `group_pi` 下，侧栏由
-- `buildSidebarItems` 从节点行数据驱动渲染。**复用 `content:pi-agents:read` 作
-- entry_code，不新增权限码、不建 code 叶子**——工具与 agent 预设/底座同属配置域、授权
-- 边界一致（均只授 super_admin，ADR-0097），符合 09 册 §3「另一视图复用列表页码」。
--
-- 仅插节点行：工具页守卫码 = agents 码（已存在叶子，无需新 code 行）。
-- INSERT OR IGNORE：数据迁移须可重放（README §4，D1 可能在部分部署重放）。
-- sort=12 排在 pi/base-persona（0224 建，sort=11）之后。
--
-- type = data。
-- rollback:
--   DELETE FROM ext_permission_nodes WHERE code = 'page_pi_tools';

INSERT OR IGNORE INTO ext_permission_nodes
  (id, code, kind, parent_code, sort, audience, path, entry_code, permission_code, name_zh, name_en, icon, i18n_key, is_visible, source, created_at_ms)
VALUES
  ('pn_pi_tools', 'page_pi_tools', 'page', 'group_pi', 12, 'desktop', 'pi/tools', 'content:pi-agents:read', NULL, '工具管理', 'Tool management', 'wrench', 'menu.item.pi_tools', 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000);
