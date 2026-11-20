-- 0209_schema_pi_task_status_priority.sql
--
-- ADR-0084：Pi 任务状态扩为三态、优先级改四档枚举。
--
-- ## 状态
-- `open` 拆成 `todo` 与 `in_progress`，`done` 保持原值。pi_task.status 是 TEXT
-- 列且无 CHECK 约束（0205），直接 UPDATE 即可，不改表结构、不动索引。
--
-- ## 优先级
-- 原 priority 是 INTEGER 0-9，ORDER BY priority DESC 依赖数值大小。保留列类型，
-- 把存量值归一到四档对应的 0/3/6/9：0→low、1-3→medium、4-6→high、7-9→urgent。
-- 结果集由 store.rowToTask 与 tools.taskList 映射回枚举，SQL 排序语义不变。
--
-- ## 幂等
-- 两条 UPDATE 重复执行结果相同，无需 NOT EXISTS 守卫。
--
-- ## rollback:
--   UPDATE pi_task SET status = 'open' WHERE status IN ('todo', 'in_progress');
--   priority 多档归一，原值无法还原；回滚后仍按四档数值口径读写。

UPDATE pi_task SET status = 'todo' WHERE status = 'open';

UPDATE pi_task SET priority = CASE
  WHEN priority >= 7 THEN 9
  WHEN priority >= 4 THEN 6
  WHEN priority >= 1 THEN 3
  ELSE 0
END;
