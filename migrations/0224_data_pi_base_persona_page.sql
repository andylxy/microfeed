-- 0224_data_pi_base_persona_page.sql
--
-- 共享底座人设从 `pi/agents` 页拆为独立第 11 个 Pi 子页（用户 2026-11-26 拍板方案 B）。
-- 底座是全局系统级配置（叠加给全站所有 agent），与「每条预设 CRUD」职责不同，混在
-- agents 页让人误以为底座隶属某条预设；拆页后 agents 页只管预设、本页只管底座。
--
-- 照 ADR-0078 的 Pi 子页同款接法：插一个 `page_pi_<x>` 节点挂 `group_pi` 下，侧栏由
-- `buildSidebarItems` 从节点行数据驱动渲染。**复用 `content:pi-agents:read` 作
-- entry_code，不新增权限码、不建 code 叶子**——底座与 agent 预设同属配置域、授权
-- 边界一致（两码均只授 super_admin，ADR-0097），符合 09 册 §3「另一视图复用列表页码」。
--
-- 仅插节点行：底座页守卫码 = agents 码（已存在叶子，无需新 code 行）。
-- INSERT OR IGNORE：数据迁移须可重放（README §4，D1 可能在部分部署重放）。
-- sort=11 排在 pi/agents（0219 建，sort=10）之后。
--
-- type = data。
-- rollback:
--   DELETE FROM ext_permission_nodes WHERE code = 'page_pi_basepersona';

INSERT OR IGNORE INTO ext_permission_nodes
  (id, code, kind, parent_code, sort, audience, path, entry_code, permission_code, name_zh, name_en, icon, i18n_key, is_visible, source, created_at_ms)
VALUES
  ('pn_pi_basepersona', 'page_pi_basepersona', 'page', 'group_pi', 11, 'desktop', 'pi/base-persona', 'content:pi-agents:read', NULL, '底座人设', 'Base persona', 'settings', 'menu.item.pi_basepersona', 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000);
