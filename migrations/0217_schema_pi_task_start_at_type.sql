-- 0217_schema_pi_task_start_at_type.sql
--
-- ADR-0094：Pi 任务加「开始日期」与「任务类型」两列，并回填历史任务。
--
-- ## 状态
-- 两条 ALTER TABLE ADD COLUMN + 三条 UPDATE。0205 已建 pi_task；本迁移改表结构、
-- 回填存量，不动既有索引（pi_task_owner 左前缀仍覆盖执行器查询，task_type 为残留过滤）。
--
-- ## 新列语义
-- pi_task.start_at  = 计划开始时间（不是实际开始时间）。**T19/UTC 口径**：
--                     YYYY-MM-DD HH:MM:SS（UTC，19 字符定长，ADR-0088 本项目域）。
--                     可空：只回填历史任务，运行期新任务由 write 路径显式写入。
-- pi_task.task_type = 任务分类，两值：
--                     'ai_agent' = AI Agent 任务，执行器跑 agent 处理；
--                     'normal'   = 普通任务，执行器跳过，留给人做（缺省）。
--                     TEXT NOT NULL DEFAULT 'normal'，不加 CHECK 约束——与 status 列
--                     无 CHECK 的既有惯例一致（0209），未知值在 rowToTask 回落 normal。
--                     **存量全 normal**：历史任务不因升级被突然自动执行（用户拍板）。
--
-- ## 回填口径（UTC 日界，R8）
-- start_at 取 due_at 的日期部分拼 UTC 零点；due_at 为空取 created_at 的日期部分；
-- 两者都空取迁移运行当天的 UTC 日期。一律用 date() 取 UTC 日——SQLite 的 date()
-- 对 T19 与带 Z 的 ISO 都先归一到 UTC 再取日，与 ADR-0088 的 T19 存储域一致。
-- 不用本地日：UTC+8 下本地 00:00~08:00 对应 UTC 前一天，混用会让同一任务在
-- 前端分组与存储口径上错开一天（R8，8h/天）。
--
-- ## 幂等
-- ALTER TABLE 用 D1 的迁移框架保证只跑一次（d1_migrations 登记后不再应用）。
-- 三条 UPDATE 带 IS NULL / 空值守卫，重跑时不再命中，无副作用（对齐 0215）。
-- task_type 用 DEFAULT 'normal' 建列后，存量行自动是 normal，无需额外 UPDATE。
--
-- ## rollback:
--   SQLite 3.35+ 支持 ALTER TABLE DROP COLUMN：
--     ALTER TABLE pi_task DROP COLUMN start_at;
--     ALTER TABLE pi_task DROP COLUMN task_type;
--   旧版 SQLite 需重建表（照 0205 的 pi_task DDL 复制列，去掉这两列）。
--   回滚后新字段的语义与已在运行的代码不兼容，须同步回滚 ADR-0094 相关代码。

ALTER TABLE pi_task ADD COLUMN start_at TEXT;

ALTER TABLE pi_task ADD COLUMN task_type TEXT NOT NULL DEFAULT 'normal';

-- 第一优先：due_at 非空，取其 UTC 日期的零点。
UPDATE pi_task SET start_at = date(due_at) || ' 00:00:00'
  WHERE start_at IS NULL AND due_at IS NOT NULL AND due_at <> '';

-- 第二优先：due_at 为空但 created_at 非空（T19/UTC），取其 UTC 日期的零点。
UPDATE pi_task SET start_at = date(created_at) || ' 00:00:00'
  WHERE start_at IS NULL AND (due_at IS NULL OR due_at = '') AND created_at IS NOT NULL AND created_at <> '';

-- 兜底：两列都空，取迁移当天的 UTC 日期零点。
UPDATE pi_task SET start_at = date('now') || ' 00:00:00'
  WHERE start_at IS NULL;
