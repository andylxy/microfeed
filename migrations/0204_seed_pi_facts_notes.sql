-- 0204_seed_pi_facts_notes.sql
--
-- Pi 助手模块（ADR-0077）一期记忆与笔记：pi_fact（事实）/ pi_fact_review
-- （冲突评审）/ pi_note（笔记）三表 + 索引。
--
-- ## 列约定（与 0203 一致）
-- id = randomShortUUID() 11 字符；owner_user_id 账号隔离；created_at /
-- updated_at 由应用写 nowIso()（UTC 秒精度）；deleted_at 软删判据；ext1~ext10 预留。
--
-- ## 语义
-- pi_fact.status 三值：active（当前有效）/ historical（已被新事实取代）/
-- uncertain（待确认）。纠错时同 batch：新行 active，旧行 historical +
-- superseded_by=新id + valid_until=nowIso()。
-- pi_fact_review.resolved_at 为 NULL 表示待处理；listFactReviews 默认只取
-- resolved_at IS NULL，避免已处理评审反复出现在待办。
-- pi_note.content 上限 100,000 字符（handler 校验，DB 不加 CHECK 以免
-- 迁移重放时旧行阻塞）。
--
-- ## FTS5 派生索引不进本迁移
-- pi_fact_fts / pi_note_fts 由运行时 CREATE VIRTUAL TABLE IF NOT EXISTS 建，
-- 前缀登记在 src/shared/ItemSearchSql.ts，快照导出按前缀剔除（0 张进快照）。
--
-- type = seed（一期建表，豁免 rollback）。

CREATE TABLE IF NOT EXISTS pi_fact (
  id            VARCHAR(11) PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  content       TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT '',
  source        TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'active',
  superseded_by VARCHAR(11),
  valid_from    TEXT,
  valid_until   TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT,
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

CREATE INDEX IF NOT EXISTS pi_fact_owner ON pi_fact (owner_user_id, status, updated_at, id);
CREATE INDEX IF NOT EXISTS pi_fact_superseded ON pi_fact (superseded_by);

CREATE TABLE IF NOT EXISTS pi_fact_review (
  id           VARCHAR(11) PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  fact_id      VARCHAR(11) NOT NULL,
  other_id     VARCHAR(11) NOT NULL,
  relationship TEXT NOT NULL,
  reason       TEXT NOT NULL DEFAULT '',
  resolved_at  TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT,
  ext1         TEXT,
  ext2         TEXT,
  ext3         TEXT,
  ext4         TEXT,
  ext5         TEXT,
  ext6         TEXT,
  ext7         TEXT,
  ext8         TEXT,
  ext9         TEXT,
  ext10        TEXT
);

CREATE INDEX IF NOT EXISTS pi_fact_review_fact ON pi_fact_review (fact_id);
CREATE INDEX IF NOT EXISTS pi_fact_review_other ON pi_fact_review (other_id);
CREATE INDEX IF NOT EXISTS pi_fact_review_owner ON pi_fact_review (owner_user_id, resolved_at, created_at);

CREATE TABLE IF NOT EXISTS pi_note (
  id            VARCHAR(11) PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  title         TEXT NOT NULL DEFAULT '',
  content       TEXT NOT NULL DEFAULT '',
  project_key   TEXT NOT NULL DEFAULT '',
  update_note   TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT,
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

CREATE INDEX IF NOT EXISTS pi_note_owner ON pi_note (owner_user_id, project_key, updated_at, id);
