-- 0220_data_grant_pi_chat_to_editor.sql
--
-- ADR-0097：Pi 对话两码向编辑角色开放。
--
-- `seed.ts` 的 `EDITOR_PERMISSIONS` 只对首次 seed 生效；存量站点的角色授权在
-- `ext_role_permissions` 里，必须由迁移补。本迁移与 seed.ts 的改动同批，漏改任一处
-- 都会让新装与存量站点的编辑角色权限不一致。
--
-- 开放的只有两码：
--   `content:pi-chat:read`   — 侧栏 Pi 分组（page_pi_chat.entry_code）+ 会话列表 / state
--   `content:pi-chat:manage` — 6 条写端点（建会话 / 指令 / continue / 切模型 / 切 agent / 删除）
-- 只给 `:read` 会让对话页打得开、每个按钮 403，故两码同批。其余 19 个 Pi 码保持
-- 只授 super_admin——配置面不向编辑角色开放。agent 下拉走对话页专用窄端点
-- `/ajax/pi/agent-options`（同守 `:read`），不下发 `content:pi-agents:read`。
--
-- `readonly` 角色（name = 默认编辑）与 editor 共用同一份权限集（`seed.ts:216`），
-- 因此同样补这两码。角色不存在时 `WHERE EXISTS` 守卫让语句不插入（与 0079 范式一致）。
--
-- ## 快照必须同批重算
-- 后台鉴权读 `ext_user_permissions` 快照（ADR-0053），权威在
-- `ext_user_roles` / `ext_role_permissions`。只补授权不重算，读侧仍是旧的 403。
-- 重算范围限定这两个角色的成员：`DELETE` + `INSERT … SELECT` 聚合，与
-- `src/server/rbac/snapshot.ts` 的 `refreshRoleMembersSnapshotStatements` 等价。
--
-- type = data。
-- rollback:
--   DELETE FROM ext_role_permissions
--    WHERE role_id IN ('r_editor', 'r_readonly')
--      AND permission_id IN ('p_content_pi_chat_read', 'p_content_pi_chat_manage');
--   -- 快照按角色整体重算，无法逐码回滚；撤销授权后按同一段 SQL 重跑一次聚合即可
--   -- 让快照回到未授权形态（`codes` 里少这两个 token）。

-- 1. 角色授权：editor / readonly 各补 2 码（4 行上限，幂等）。
INSERT OR IGNORE INTO ext_role_permissions (role_id, permission_id)
  SELECT 'r_editor', 'p_content_pi_chat_read'
  WHERE EXISTS (SELECT 1 FROM ext_roles WHERE id = 'r_editor');
INSERT OR IGNORE INTO ext_role_permissions (role_id, permission_id)
  SELECT 'r_editor', 'p_content_pi_chat_manage'
  WHERE EXISTS (SELECT 1 FROM ext_roles WHERE id = 'r_editor');
INSERT OR IGNORE INTO ext_role_permissions (role_id, permission_id)
  SELECT 'r_readonly', 'p_content_pi_chat_read'
  WHERE EXISTS (SELECT 1 FROM ext_roles WHERE id = 'r_readonly');
INSERT OR IGNORE INTO ext_role_permissions (role_id, permission_id)
  SELECT 'r_readonly', 'p_content_pi_chat_manage'
  WHERE EXISTS (SELECT 1 FROM ext_roles WHERE id = 'r_readonly');

-- 2. 重算这两个角色全部成员的权限快照。
DELETE FROM ext_user_permissions
 WHERE user_id IN (
   SELECT user_id FROM ext_user_roles WHERE role_id IN ('r_editor', 'r_readonly')
 );

INSERT INTO ext_user_permissions
       (user_id, codes, is_member, admin_login_allowed, updated_at)
SELECT ur.user_id,
       COALESCE(
         json_group_array(DISTINCT p.code) FILTER (WHERE p.code IS NOT NULL),
         '[]'
       ),
       MAX(r.is_member),
       MAX(r.allow_admin_login),
       CURRENT_TIMESTAMP
  FROM ext_user_roles ur
  JOIN ext_roles r ON r.id = ur.role_id
  LEFT JOIN ext_role_permissions rp ON rp.role_id = ur.role_id
  LEFT JOIN ext_permissions p ON p.id = rp.permission_id
 WHERE ur.user_id IN (
   SELECT user_id FROM ext_user_roles WHERE role_id IN ('r_editor', 'r_readonly')
 )
 GROUP BY ur.user_id;
