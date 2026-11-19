-- 0207_schema_pi_physical_delete.sql
--
-- ADR-0080：Pi 全模块取消软删除，所有删除交互一律物理删除。
-- 本迁移删掉 7 张 pi_* 表的 `deleted_at`，以及 pi_session 的 `deleting` 栅栏列。
--
-- ## 执行顺序
-- `pi_session_owner` 索引含 `deleted_at`，必须先 DROP INDEX 再 DROP COLUMN，
-- 最后按新列集 `(owner_user_id, updated_at, id)` 重建；其余 pi_* 索引都不含
-- `deleted_at`，直接删列即可。Pi 表的 FTS 触发器（`pi_fact_fts_*` / `pi_note_fts_*`，
-- 见 src/shared/ItemSearchSql.ts）只同步 content/category/title，不引用待删列；也没有视图
-- 或 CHECK 引用这两列。
--
-- ## 先清历史软删行，再删列
-- 读路径已不再带 `deleted_at IS NULL`，若直接删列，升级前标了 `deleted_at` 的行会
-- 全部「复活」。删列前先把 7 张表的软删行物理清掉，并连带清理从属行。
-- `pi_session` 的软删行另有 DO 存储，SQL 无法清理；如本地/生产存在这类行，其 DO
-- 存储会残留到下次同 id 会话，属已知限制（软删功能已下线，不再产生新行）。
--
-- ## rollback:
--   ALTER TABLE pi_session ADD COLUMN deleted_at TEXT;
--   ALTER TABLE pi_session ADD COLUMN deleting INTEGER NOT NULL DEFAULT 0;
--   ALTER TABLE pi_fact ADD COLUMN deleted_at TEXT;
--   ALTER TABLE pi_fact_review ADD COLUMN deleted_at TEXT;
--   ALTER TABLE pi_note ADD COLUMN deleted_at TEXT;
--   ALTER TABLE pi_task ADD COLUMN deleted_at TEXT;
--   ALTER TABLE pi_rule ADD COLUMN deleted_at TEXT;
--   ALTER TABLE pi_ai_provider ADD COLUMN deleted_at TEXT;
--   回滚只恢复列结构，不恢复历史软删数据（物理删除不可逆）。

DELETE FROM pi_fact_review WHERE deleted_at IS NOT NULL
  OR fact_id IN (SELECT id FROM pi_fact WHERE deleted_at IS NOT NULL)
  OR other_id IN (SELECT id FROM pi_fact WHERE deleted_at IS NOT NULL);
DELETE FROM pi_fact WHERE deleted_at IS NOT NULL;
DELETE FROM pi_note WHERE deleted_at IS NOT NULL;
DELETE FROM pi_task WHERE deleted_at IS NOT NULL;
DELETE FROM pi_rule_run WHERE rule_id IN (SELECT id FROM pi_rule WHERE deleted_at IS NOT NULL);
DELETE FROM pi_pending_action WHERE target_id IN (SELECT id FROM pi_rule WHERE deleted_at IS NOT NULL);
DELETE FROM pi_rule WHERE deleted_at IS NOT NULL;
DELETE FROM pi_ai_provider WHERE deleted_at IS NOT NULL;
DELETE FROM pi_session WHERE deleted_at IS NOT NULL;

DROP INDEX IF EXISTS pi_session_owner;
ALTER TABLE pi_session DROP COLUMN deleted_at;
ALTER TABLE pi_session DROP COLUMN deleting;
CREATE INDEX IF NOT EXISTS pi_session_owner ON pi_session (owner_user_id, updated_at, id);

ALTER TABLE pi_fact DROP COLUMN deleted_at;
ALTER TABLE pi_fact_review DROP COLUMN deleted_at;
ALTER TABLE pi_note DROP COLUMN deleted_at;
ALTER TABLE pi_task DROP COLUMN deleted_at;
ALTER TABLE pi_rule DROP COLUMN deleted_at;
ALTER TABLE pi_ai_provider DROP COLUMN deleted_at;
