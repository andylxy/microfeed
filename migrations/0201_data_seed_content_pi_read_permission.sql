-- 0201_data_seed_content_pi_read_permission.sql
--
-- 新增权限码 `content:pi:read`（`yarn rbac:gen` 生成，说明见 docs/zh/14-authorization-data-model.md）。
--
-- 为什么用 data 而不是 seed：seed 类是建表后的初始数据，由 00xx 系列承担；
-- 0108 之后新增的码一律走 data，与 0142 / 0154 的既有做法一致。
--
-- 本码守卫后台页面 `pi`，但页面节点的 code 与路由没有可靠映射（原因见
-- 脚本里 renderMigration 的注释），所以本迁移不写节点行。要让它出现在权限树时，
-- 在 `ext_permission_nodes` 现状上补一条：
--
--   INSERT OR IGNORE INTO ext_permission_nodes
--     (id, code, kind, parent_code, sort, audience, permission_code, name_zh, name_en,
--      icon, i18n_key, is_visible, source, created_at_ms, path, entry_code) VALUES
--     ('pn_content_pi_read', 'content:pi:read', 'code', '<父级页面节点>', 0, 'desktop',
--      'content:pi:read', 'Pi 助手查看', NULL, NULL, NULL, 1, 'seed',
--      CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'pi', 'content:pi:read');
--
-- 注意 `0133` 的触发器要求：写 entry_code 就必须同时写非空 path。
--
-- type = data。回滚块反向删除；执行器不会自动跑它。
-- rollback:
--   （本迁移没有节点行）
--   DELETE FROM ext_permissions WHERE code = 'content:pi:read';

INSERT OR IGNORE INTO ext_permissions (id, code, name) VALUES
  ('p_content_pi_read', 'content:pi:read', 'Pi 助手查看');
