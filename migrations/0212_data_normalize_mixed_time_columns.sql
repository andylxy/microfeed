-- 0212_data_normalize_mixed_time_columns.sql
--
-- 时间格式统一（ADR-0088）：把「同一列里混存多种写法」的 10 个列归一成各自域的格式。
--
-- ## 为什么必须修
-- 这些列现在同时存在 `2026-11-22 03:41:23`（`T19`，空格分隔）、
-- `2026-09-22T03:57:25.158Z`（`ISO`）、`2026-10-17 07:05:00.639`（`T23`）
-- 与 epoch 毫秒整数。字典序比较在**第 11 个字符**分岔：空格 `0x20` < `T` `0x54`，
-- 于是 `T19` 永远排在 `ISO` 前面，与真实时间无关。后果是
-- `ORDER BY "createdAt"` 取到错的哪一行、`WHERE x >= ?` 漏行、`LIMIT 1` 选错记录。
--
-- 实测（本地实例 ctwh-881019-xyz，只读探针）：
--   settings.created_at      14 行 = T19×13 + ISO×1
--   settings.updated_at      14 行 = T19×8 + ISO×5 + INT13×1
--   channels.created_at      13 行 = ISO×10 + T19×3
--   channels.updated_at      13 行 = T19×10 + ISO×3
--   pages.created_at          2 行 = T19×2
--   pages.updated_at          2 行 = T19×1 + ISO×1
--   auth_session.createdAt   93 行 = ISO×92 + T23×1
--   auth_account.createdAt    9 行 = ISO×8 + T19×1
--   auth_account.updatedAt    9 行 = ISO×6 + T23×1 + INT13×1 + T19×1
--   ext_content_audit.created_at 49 行 = T19×49（历史上有过毫秒写法，见下）
-- 合计 218 个值。
--
-- ## 为什么目标格式不是同一个
-- 目标格式跟着**域**走，依据是「这一列的写入方是谁」：
-- - 前 9 列属**上游 / 框架域**（`settings` / `channels` / `pages` 由 FeedDb 用
--   `new Date().toISOString()` 写，`auth_*` 由 better-auth 自己写）→ 归 `ISO`。
--   它们的写入方不归本项目管，改成 `T19` 只会换个方向继续被污染。
-- - `ext_content_audit.created_at` 属**本项目域** → 归 `T19`。两个 INSERT
--   （`extContentAudit.ts` / `extContentCorrection.ts`）都不写 created_at，走
--   `DEFAULT CURRENT_TIMESTAMP`，产出本来就是 `T19`；历史上审计模块写过 epoch 毫秒，
--   `audit-handlers.ts` 的 `CREATED_AT_MS` 就是为这种混存写的兜底。本实例 49 行
--   全 `T19`，这段 UPDATE 对它是恒等变换，只在老实例上清掉遗留毫秒值。
--
-- ## 表达式与 TS 常量同源
-- 下面每个 `CASE` 与 `src/shared/DateTime.ts` 的 `dbTimeToIsoSql(列名)` /
-- `dbTimeToT19Sql(列名)` 逐字相同，由 `tests/unit/datetime-unification.test.ts`
-- 读本文件比对（SQL 无法在运行时 import）。改表达式时两处必须同批改。
--
-- ## 幂等
-- 表达式对已是目标格式的值是恒等变换（`strftime` 解析后再格式化，毫秒保留），
-- 重跑无副作用；`WHERE ... IS NOT NULL` 只碰有值行。

UPDATE settings SET created_at = CASE WHEN typeof("created_at") IN ('integer', 'real') AND CAST("created_at" AS INTEGER) >= 100000000000 THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("created_at" AS REAL) / 1000.0, 'unixepoch') WHEN typeof("created_at") IN ('integer', 'real') THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("created_at" AS REAL), 'unixepoch') ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', "created_at"), "created_at") END WHERE created_at IS NOT NULL;

UPDATE settings SET updated_at = CASE WHEN typeof("updated_at") IN ('integer', 'real') AND CAST("updated_at" AS INTEGER) >= 100000000000 THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("updated_at" AS REAL) / 1000.0, 'unixepoch') WHEN typeof("updated_at") IN ('integer', 'real') THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("updated_at" AS REAL), 'unixepoch') ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', "updated_at"), "updated_at") END WHERE updated_at IS NOT NULL;

UPDATE channels SET created_at = CASE WHEN typeof("created_at") IN ('integer', 'real') AND CAST("created_at" AS INTEGER) >= 100000000000 THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("created_at" AS REAL) / 1000.0, 'unixepoch') WHEN typeof("created_at") IN ('integer', 'real') THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("created_at" AS REAL), 'unixepoch') ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', "created_at"), "created_at") END WHERE created_at IS NOT NULL;

UPDATE channels SET updated_at = CASE WHEN typeof("updated_at") IN ('integer', 'real') AND CAST("updated_at" AS INTEGER) >= 100000000000 THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("updated_at" AS REAL) / 1000.0, 'unixepoch') WHEN typeof("updated_at") IN ('integer', 'real') THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("updated_at" AS REAL), 'unixepoch') ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', "updated_at"), "updated_at") END WHERE updated_at IS NOT NULL;

UPDATE pages SET created_at = CASE WHEN typeof("created_at") IN ('integer', 'real') AND CAST("created_at" AS INTEGER) >= 100000000000 THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("created_at" AS REAL) / 1000.0, 'unixepoch') WHEN typeof("created_at") IN ('integer', 'real') THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("created_at" AS REAL), 'unixepoch') ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', "created_at"), "created_at") END WHERE created_at IS NOT NULL;

UPDATE pages SET updated_at = CASE WHEN typeof("updated_at") IN ('integer', 'real') AND CAST("updated_at" AS INTEGER) >= 100000000000 THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("updated_at" AS REAL) / 1000.0, 'unixepoch') WHEN typeof("updated_at") IN ('integer', 'real') THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("updated_at" AS REAL), 'unixepoch') ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', "updated_at"), "updated_at") END WHERE updated_at IS NOT NULL;

UPDATE auth_session SET "createdAt" = CASE WHEN typeof("createdAt") IN ('integer', 'real') AND CAST("createdAt" AS INTEGER) >= 100000000000 THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("createdAt" AS REAL) / 1000.0, 'unixepoch') WHEN typeof("createdAt") IN ('integer', 'real') THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("createdAt" AS REAL), 'unixepoch') ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', "createdAt"), "createdAt") END WHERE "createdAt" IS NOT NULL;

UPDATE auth_account SET "createdAt" = CASE WHEN typeof("createdAt") IN ('integer', 'real') AND CAST("createdAt" AS INTEGER) >= 100000000000 THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("createdAt" AS REAL) / 1000.0, 'unixepoch') WHEN typeof("createdAt") IN ('integer', 'real') THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("createdAt" AS REAL), 'unixepoch') ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', "createdAt"), "createdAt") END WHERE "createdAt" IS NOT NULL;

UPDATE auth_account SET "updatedAt" = CASE WHEN typeof("updatedAt") IN ('integer', 'real') AND CAST("updatedAt" AS INTEGER) >= 100000000000 THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("updatedAt" AS REAL) / 1000.0, 'unixepoch') WHEN typeof("updatedAt") IN ('integer', 'real') THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST("updatedAt" AS REAL), 'unixepoch') ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', "updatedAt"), "updatedAt") END WHERE "updatedAt" IS NOT NULL;

UPDATE ext_content_audit SET created_at = CASE WHEN typeof("created_at") IN ('integer', 'real') AND CAST("created_at" AS INTEGER) >= 100000000000 THEN strftime('%Y-%m-%d %H:%M:%S', CAST("created_at" AS REAL) / 1000.0, 'unixepoch') WHEN typeof("created_at") IN ('integer', 'real') THEN strftime('%Y-%m-%d %H:%M:%S', CAST("created_at" AS REAL), 'unixepoch') ELSE COALESCE(strftime('%Y-%m-%d %H:%M:%S', "created_at"), "created_at") END WHERE created_at IS NOT NULL;

-- rollback:
-- 归一不可逆：原值是哪种写法（T19 / T23 / 毫秒整数）的信息在 UPDATE 里被丢弃，
-- 无法从结果反推某一行的历史格式。回滚只到「数据层面」这一步：
--   1) 停写（暂停 cron 与后台写操作）；
--   2) 用迁移前的库备份整表恢复（本地实例：`.microfeed/instances/<name>/local-state/`
--      下的 sqlite 文件；远程：`wrangler d1 export --remote`）；
--   3) 若只回滚单表，按备份逐表 `INSERT OR REPLACE` 覆盖回来。
-- 不提供反向 UPDATE：把 218 个值一律改回某一种写法并不能复原混存，只会制造新的混存。
-- 重跑本迁移无副作用（表达式对目标格式是恒等变换），误执行后不需要回滚。
