-- 0218_schema_pi_audit_readonly_log.sql
--
-- ADR-0095：Pi 审计页改纯只读追溯记录，退役回滚。
--
-- ## 两件事
-- 1. `content:pi-audit:manage` 退役：回滚端点 `ajax/pi/audit/[id]/rollback` 已下线，
--    该码在代码里零消费方，留着只会让人以为还有写入口。
-- 2. 索引重排。列表从「按账号过滤」改为「管理员全量视图」（ADR-0095 D2）：
--    keyset 分页 `ORDER BY written_at DESC, id DESC` 走不到既有
--    `pi_action_log_owner (owner_user_id, written_at, id)` 的左前缀。
--    本地副本实测查询计划（19 行 / 加索引后）：
--      · 全量 / 日期区间 → `SCAN|SEARCH USING INDEX pi_action_log_written`，无排序溢出
--      · `flag=?`  → 若只有单列 `pi_action_log_flag`，计划出现 `USE TEMP B-TREE FOR ORDER BY`
--      · `flag=?`  → 换成 `(flag, written_at, id)` 复合索引后等值 + 有序一次吃到，溢出消失
--      · `owner_user_id=?` → `SEARCH USING INDEX pi_action_log_owner`
--      · 关键词 `LIKE '%…%'` → 没有索引前缀，实测 `SCAN l` + `USE TEMP B-TREE FOR ORDER BY`，
--        这条分支只能靠单账号 2000 行上限与页面默认日期收窄兜住（ADR-0095 后果段同口径）
--    所以：新增两条复合索引，并**删掉被复合索引左前缀覆盖的单列 `pi_action_log_flag`**。
--    `source` 单筛在这个量级实测同样走全表扫（19 行时规划器不选索引），
--    不为它加第三条索引——写入路径每条审计都要维护索引，收益不抵成本。
--
-- ## 保留项
-- - `pi_action_log_owner` 不删：按操作人（`ownerUserId`）筛选仍走它的左前缀。
-- - `pi_action_log.rolled_back_at` 列不删、`rollback` flag 值不删：历史 1 条数据仍可读。
--
-- 删除顺序按依赖：角色授权 → 节点 → 权限码（同 0135 先例）。
-- type = schema + cleanup。rollback 见文件末尾（注释块，执行器不会跑）。
-- rollback:
--   DROP INDEX IF EXISTS pi_action_log_flag_written;
--   DROP INDEX IF EXISTS pi_action_log_written;
--   CREATE INDEX IF NOT EXISTS pi_action_log_flag ON pi_action_log (flag);
--   INSERT OR IGNORE INTO ext_permissions (id, code, name)
--     VALUES ('p_content_pi_audit_manage', 'content:pi-audit:manage', 'Pi 审计维护');
--   INSERT OR IGNORE INTO ext_permission_nodes
--     (id, code, kind, parent_code, sort, audience, permission_code, name_zh, name_en,
--      icon, i18n_key, is_visible, source, created_at_ms)
--     VALUES ('pn_pi_audit_manage', 'content:pi-audit:manage', 'code', 'page_pi_audit', 1,
--             'desktop', 'content:pi-audit:manage', NULL, NULL, NULL, NULL, 1, 'seed',
--             CAST(strftime('%s', 'now') AS INTEGER) * 1000);

CREATE INDEX IF NOT EXISTS pi_action_log_written ON pi_action_log (written_at, id);

CREATE INDEX IF NOT EXISTS pi_action_log_flag_written ON pi_action_log (flag, written_at, id);

DROP INDEX IF EXISTS pi_action_log_flag;

DELETE FROM ext_role_permissions WHERE permission_id = 'p_content_pi_audit_manage';

DELETE FROM ext_permission_nodes WHERE code = 'content:pi-audit:manage';

DELETE FROM ext_permissions WHERE code = 'content:pi-audit:manage';
