-- 0211_schema_pi_notification.sql
--
-- Pi 自动化模块（ADR-0077 D2 修订）：通知中心 + 失败去重所需的状态列。
--
-- ## 为什么要 last_status
-- 「规则连续失败只在首次发通知」需要知道上一次执行的结局。Talorys 靠
-- tal_automations.status 列（talorys-agent.ts:140 `a.status === "failed"`），
-- 本项目 pi_rule 只有 enabled / last_run_at / run_count，无结局列，故补一列。
-- 取值：'ok' / 'failed' / NULL（从未执行过）。
--
-- ## 为什么 pi_notification 要 owner_user_id
-- cron 的 dueRules（store.ts:1092）是跨账号扫描的（管理员规则对所有账号生效），
-- 通知必须落到规则所属账号，否则越权或串号。
--
-- ## 幂等
-- 建表 / 建索引 IF NOT EXISTS；ALTER TABLE ADD COLUMN 天然不可重放（SQLite 无
-- `ADD COLUMN IF NOT EXISTS`），由 d1_migrations 的文件名记账保证一次
-- （migrations/README.md §约定 4 的列级 DDL 例外）。
--
-- ## ext1 / ext2 的约定（无 schema 约束，靠写入端与读取端共同遵守）
--   ext1 = 规则类型：'reminder' / 'digest' / 'agent_prompt'
--   ext2 = 执行结局：'ok' / 'failed'
-- 读取端（store.ts rowToNotification）对两列都做容错回落：ext1 非法按 'reminder'、
-- ext2 非法按 'ok'，手工插入或未来新增 kind 都不会让渲染崩掉。
-- 「执行失败」这类界面措辞不进 body，由前端按 ext2 渲染红标，避免中英文界面看到同一句中文。
--
-- ## rollback:
--   DROP TABLE IF EXISTS pi_notification;
--   注意：回滚不删除 pi_rule.last_status 列（SQLite 无 DROP COLUMN IF EXISTS）；
--   该列对旧代码是未知列，SELECT * 会多带一个字段，不影响行为。

ALTER TABLE pi_rule ADD COLUMN last_status TEXT;

CREATE TABLE IF NOT EXISTS pi_notification (
  id            VARCHAR(11) PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  rule_id       VARCHAR(11) NOT NULL,
  run_id        VARCHAR(11) NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,
  read_at       TEXT,
  created_at    TEXT NOT NULL,
  ext1          TEXT,
  ext2          TEXT,
  ext3          TEXT,
  ext4          TEXT,
  ext5          TEXT,
  ext6          TEXT,
  ext7          TEXT,
  ext8          TEXT,
  ext9          TEXT,
  ext10         TEXT
);

-- 一次执行最多一条通知：唯一索引同时承担幂等（INSERT OR IGNORE）与去重。
CREATE UNIQUE INDEX IF NOT EXISTS pi_notification_run ON pi_notification (run_id);

-- 未读计数：owner_user_id + read_at IS NULL 的区间定位，再按 created_at 倒序取列表。
CREATE INDEX IF NOT EXISTS pi_notification_unread ON pi_notification (owner_user_id, read_at, created_at);

-- 列表 keyset 分页：(owner, created_at, id) 复合游标，避免同毫秒并列漏行。
CREATE INDEX IF NOT EXISTS pi_notification_list ON pi_notification (owner_user_id, created_at, id);
