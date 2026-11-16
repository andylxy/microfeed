-- 0202_data_seed_content_pi_manage_permission.sql
--
-- 新增权限码 `content:pi:manage`（`yarn rbac:gen` 生成，说明见 docs/zh/14-authorization-data-model.md）。
--
-- 为什么用 data 而不是 seed：seed 类是建表后的初始数据，由 00xx 系列承担；
-- 0108 之后新增的码一律走 data，与 0142 / 0154 的既有做法一致。
--
-- 本码没有守卫任何后台页面（`ADMIN_PAGE_GUARDS` 里查不到），属能力码。
-- 能力码通常仍需一个 kind='code' 节点才能在角色编辑器里勾选，但父级取决于它
-- 归属哪个功能组，静态信息无法判定，所以本迁移不写节点行。
--
-- type = data。回滚块反向删除；执行器不会自动跑它。
-- rollback:
--   （本迁移没有节点行）
--   DELETE FROM ext_permissions WHERE code = 'content:pi:manage';

INSERT OR IGNORE INTO ext_permissions (id, code, name) VALUES
  ('p_content_pi_manage', 'content:pi:manage', 'Pi 助手维护');
