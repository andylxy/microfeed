-- 0205_schema_pi_tasks_rules.sql
--
-- Pi 助手模块（ADR-0077）二期建表：任务、提醒规则及其执行记录、自动写审计日志、
-- 待确认动作（仅规则特例）、每日用量、名录外 AI 提供商（D7）。
-- 一期三表（pi_session / pi_fact / pi_fact_review / pi_note）已在 0203/0204 建好。
--
-- ## 列约定
-- id = randomShortUUID() 11 字符（pi_usage_daily 例外：主键是 (day, owner_user_id)，
-- 它是一行一天的累计值，没有单条实体语义）；owner_user_id 账号隔离；
-- created_at / updated_at 应用写 nowIso()（UTC 秒精度）；deleted_at 软删；ext1~ext10 预留。
--
-- ## 语义要点
-- pi_rule.kind 三值：reminder（纯提醒）/ digest（聚合摘要）/ agent_prompt
--   （只读聚合调用一次 AI 生成提示写 pi_rule_run.result，不写业务表；默认 enabled=0）。
-- pi_rule.next_run_at 是 cron 扫描的唯一判据（enabled=1 AND next_run_at <= now）；
--   computeNextRun 日历遍历上限 400 天，超限置 enabled=0 并写 status='failed' 的执行记录。
-- pi_rule_run 保留最近 500 条（store 的 pruneRuleRuns 负责）。
-- pi_action_log 保留最近 2000 条；flag 5 值（normal/supersede/delete/cross_project/rollback）。
-- pi_pending_action 只服务 pi_rule 的变更特例：TTL 14 天，confirm 走条件认领
--   （status='pending' AND expires_at > now）保证 exactly-once。
-- pi_usage_daily 按 UTC 日界累加（免费额度 00:00 UTC 重置 = GMT+8 08:00）。
-- pi_ai_provider.api_key_ref 只存 Cloudflare Secret **名**（如 PI_PROVIDER_<id>），
--   禁止存 URL/Key 明文；base_url 仅 https（防 SSRF，校验在 providers.ts）。
--
-- 派生 FTS5 不在此迁移（见 0204 与 ItemSearchSql.ts）。
--
-- rollback:
--   本迁移只建新表与新索引，没有改写既有数据。回滚 = 按依赖逆序 DROP：
--   pi_ai_provider → pi_usage_daily → pi_pending_action → pi_action_log →
--   pi_rule_run → pi_rule → pi_task。注意 pi_pending_action.target_id 与
--   pi_action_log.target_id 是逻辑引用（无外键），先删它们再删目标表可避免悬垂语义。

CREATE TABLE IF NOT EXISTS pi_task (
  id            VARCHAR(11) PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'open',
  priority      INTEGER NOT NULL DEFAULT 0,
  due_at        TEXT,
  project_key   TEXT NOT NULL DEFAULT '',
  completed_at  TEXT,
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

CREATE INDEX IF NOT EXISTS pi_task_owner ON pi_task (owner_user_id, status, due_at);
CREATE INDEX IF NOT EXISTS pi_task_updated ON pi_task (owner_user_id, updated_at, id);

CREATE TABLE IF NOT EXISTS pi_rule (
  id            VARCHAR(11) PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'reminder',
  message       TEXT NOT NULL DEFAULT '',
  schedule_spec TEXT NOT NULL DEFAULT '',
  timezone      TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  enabled       INTEGER NOT NULL DEFAULT 1,
  schedule_id   TEXT,
  next_run_at   TEXT,
  last_run_at   TEXT,
  run_count     INTEGER NOT NULL DEFAULT 0,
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

CREATE INDEX IF NOT EXISTS pi_rule_owner ON pi_rule (owner_user_id, enabled, next_run_at);
-- cron 分支跨账号扫 `enabled=1 AND next_run_at <= now`，前面那条以 owner_user_id
-- 开头无法覆盖；这条让扫描走 (enabled, next_run_at) 区间而不全表扫（规则行数量级小）。
CREATE INDEX IF NOT EXISTS pi_rule_due ON pi_rule (enabled, next_run_at);

CREATE TABLE IF NOT EXISTS pi_rule_run (
  id          VARCHAR(11) PRIMARY KEY,
  rule_id     VARCHAR(11) NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL DEFAULT 'running',
  result      TEXT,
  error       TEXT,
  created_at  TEXT NOT NULL,
  ext1        TEXT,
  ext2        TEXT,
  ext3        TEXT,
  ext4        TEXT,
  ext5        TEXT,
  ext6        TEXT,
  ext7        TEXT,
  ext8        TEXT,
  ext9        TEXT,
  ext10       TEXT
);

CREATE INDEX IF NOT EXISTS pi_rule_run_started ON pi_rule_run (started_at);
CREATE INDEX IF NOT EXISTS pi_rule_run_rule ON pi_rule_run (rule_id, started_at);

CREATE TABLE IF NOT EXISTS pi_action_log (
  id             VARCHAR(11) PRIMARY KEY,
  owner_user_id  TEXT NOT NULL,
  tool           TEXT NOT NULL,
  target_table   TEXT NOT NULL,
  target_id      VARCHAR(11) NOT NULL,
  before_json    TEXT,
  after_json     TEXT,
  source         TEXT NOT NULL,
  flag           TEXT NOT NULL DEFAULT 'normal',
  rolled_back_at TEXT,
  written_at     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  ext1           TEXT,
  ext2           TEXT,
  ext3           TEXT,
  ext4           TEXT,
  ext5           TEXT,
  ext6           TEXT,
  ext7           TEXT,
  ext8           TEXT,
  ext9           TEXT,
  ext10          TEXT
);

CREATE INDEX IF NOT EXISTS pi_action_log_owner ON pi_action_log (owner_user_id, written_at, id);
CREATE INDEX IF NOT EXISTS pi_action_log_target ON pi_action_log (target_table, target_id);
CREATE INDEX IF NOT EXISTS pi_action_log_flag ON pi_action_log (flag);

CREATE TABLE IF NOT EXISTS pi_pending_action (
  id               VARCHAR(11) PRIMARY KEY,
  owner_user_id    TEXT NOT NULL,
  conversation_id  VARCHAR(11),
  tool             TEXT NOT NULL,
  target_id        VARCHAR(11),
  target_version   INTEGER NOT NULL DEFAULT 0,
  payload          TEXT NOT NULL,
  preview          TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT 'pending',
  expires_at       TEXT NOT NULL,
  resolved_at      TEXT,
  result           TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  ext1             TEXT,
  ext2             TEXT,
  ext3             TEXT,
  ext4             TEXT,
  ext5             TEXT,
  ext6             TEXT,
  ext7             TEXT,
  ext8             TEXT,
  ext9             TEXT,
  ext10            TEXT
);

CREATE INDEX IF NOT EXISTS pi_pending_action_status ON pi_pending_action (status, expires_at);
CREATE INDEX IF NOT EXISTS pi_pending_action_owner ON pi_pending_action (owner_user_id, status);

CREATE TABLE IF NOT EXISTS pi_usage_daily (
  day            TEXT NOT NULL,
  owner_user_id  TEXT NOT NULL,
  ai_requests    INTEGER NOT NULL DEFAULT 0,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  tool_calls     INTEGER NOT NULL DEFAULT 0,
  ai_errors      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, owner_user_id)
);

CREATE TABLE IF NOT EXISTS pi_ai_provider (
  id            VARCHAR(11) PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name          TEXT NOT NULL,
  base_url      TEXT NOT NULL,
  model_id      TEXT NOT NULL,
  api_type      TEXT NOT NULL DEFAULT 'openai-completions',
  api_key_ref   TEXT NOT NULL,
  priority      INTEGER NOT NULL DEFAULT 100,
  enabled       INTEGER NOT NULL DEFAULT 1,
  last_error    TEXT,
  last_error_at TEXT,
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

CREATE INDEX IF NOT EXISTS pi_ai_provider_owner ON pi_ai_provider (owner_user_id, enabled, priority, id);
