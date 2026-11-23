# ADR-0088: 时间格式按「写入方归属」分域统一，跨域一律走解析函数

全项目 86 张表里，时间的物理写法实测有 5 种（`T19` / `ISO` / `T23` / epoch 毫秒 / `YYYY-MM-DD`），其中 10 个列在**同一列里**混存多种写法（218 个值，6 张表），导致 `ORDER BY` 错序、`WHERE >= ?` 漏行、`ORDER BY ... LIMIT 1` 选错记录。本决策不做「全项目压成一种字符串」，改为**按写入方归属分两个域、域内锁死单一格式、跨域用解析函数代替字符串比较**，并把不可统一的列逐条写明理由与替代做法。

- 状态：Accepted（2026-11-22 拍板，依据本地实例只读探针实测 111 个有值时间列）
- 关联：ADR-0062（独立模块读写层范式）、ADR-0077（Pi 模块，`pi_*` 全 `T19`）
- 依据：`docs/plan/2026-11-22-time-format-unification.md`、`migrations/0212_data_normalize_mixed_time_columns.sql`、`src/shared/DateTime.ts`

## 决策

1. **D1 两个存储域，域内锁死单一格式**：
   - **本项目域** = `pi_*`、`webhook_*`、`book_chapter` / `book_info` / `fang_yao` / `ming_ci` / `yao_alias` / `zhong_yao` 等本项目新写的表，以及 `ext_*` 的 TEXT 时间列 → **`YYYY-MM-DD HH:MM:SS`（UTC，19 字符，`T19`）**。定长、可字符串比较、可走索引前缀。
   - **上游 / 框架域** = `items` / `feeds` / `pages` / `channels` / `settings`（上游核心表）与 `auth_*` / `oauth_*` / `passkey`（better-auth 自己写）→ **ISO 8601 带 `Z`（`ISO`）**。这两个域的写入方不归本项目管，改格式只会换个方向继续被污染。
2. **D2 单一写入口 `src/shared/DateTime.ts`**：`toIso(date)` / `nowIso()` 产 `T19`，`nowInstant()` 产 ISO，`toInstant(value)` 把任意存量写法解析成 ISO，`toEpochMs(value)` 解析成毫秒，`toDayKey(date)` 管日聚合键，`dbTimeToIsoSql(列)` / `dbTimeToT19Sql(列)` 产迁移用的 SQL 片段，`MIXED_TIME_COLUMNS` 登记混存清单与各自目标域。原先 7 份重复的 `nowIso`（6 个 store 各一份 + `pi/store.ts` 一份）合并为 1 份；`pi/store.ts` 保留 re-export，`action-log` / `pending-actions` / `PiAssistant` / `tools` 的 `from "./store"` 引用路径不变。
   - **命名遗留**：`toIso` / `nowIso` 产的是 `T19`，不是 ISO 8601。这两个名字有 90 个调用点，改名只制造噪音 diff；JSDoc 已在首屏写明「要 ISO 用 `nowInstant()`」。
3. **D3 跨域读取与比较不许「猜格式」**：
   - SQL 里的排序与范围比较一律 `unixepoch("列")` —— SQLite 同时认 `T19`、`T23`、`ISO`。`ORDER BY` 里再加 `unixepoch(列) IS NULL` 先排脏值，否则 `ASC LIMIT 1` 会选中解析失败的行（`NULL` 在 SQLite 升序里排最前）。
   - JS 里读时间一律 `toInstant()` / `toEpochMs()`，**禁止** `new Date(值)` —— 不带时区后缀的写法会被 V8 按运行时本地时区解释，非 UTC 环境整体偏一个时区。
   - 展示一律 `formatAdminDbDateTime`（`src/client/admin-date-format.ts`，已能同时处理两种写法）——**存储格式不泄漏到界面**：`T19`、`ISO`、`T23` 同一时刻渲染出逐字相同的 `2026-11-22 14:05:33`（本地时区、24 小时制、与语言无关，`Intl` / `toLocaleString` 禁用）。组件里不许自己拼 `replace(" ", "T") + "Z"`：拿到已带 `Z` 的 ISO 串会拼成 `...ZZ` 解析失败，界面退化成原始串或 `NaN-NaN-NaN`。
4. **D4 迁移 0212 只动混存列**：10 列 218 个值归一到**各自域**的格式（前 9 列 → `ISO`，`ext_content_audit.created_at` → `T19`）。表达式在 SQL 文件里逐字写出、与 `dbTimeToIsoSql()` / `dbTimeToT19Sql()` 同源，由单测读文件比对 + 内存库实跑。
5. **D5 写入端同步**：`settings-store.ts` 的 upsert 不再依赖 `DEFAULT CURRENT_TIMESTAMP`，显式写 `created_at` / `updated_at` 的 ISO 值——否则迁移完还会被这条语句重新污染。
6. **D6 排序与过期判断改解析，不改数据**：`listAccountSessions` / `listOAuthClients` / `adminOwner` / `app-account-binding` 的 `ORDER BY "createdAt"` 换成 `ORDER BY unixepoch(...)`；`pruneRetainedLogs` 的 `auth_session.expiresAt <= ?` 与 `password-setup.ts` 的 `"expiresAt" > ?` 换成 `unixepoch()` 两侧比较；`oauth-access.ts` 的本地量级判定删掉，改 `toEpochMs()`（解析失败按「已过期」处理，不放行无限期令牌）。这些列由框架写，格式可能随版本变，字符串比较是定时炸弹。

## 不能统一 / 不值得统一的 4 类（各给做法）

| # | 列 | 为什么不统一 | 本决策给的做法 |
|---|---|---|---|
| ① | `pi_usage_daily.day`、`webhook_events.budget_day`、`ext_app_login_log.log_date`（3 个） | 存的是**日聚合键**（`2026-11-17`），不是时刻。改成 19 字符会让 `GROUP BY day` 退化为 `GROUP BY substr(day,1,10)`，索引失效、每次聚合全表扫 | 保持 `YYYY-MM-DD`；`new Date(x).toISOString().slice(0,10)` 这种形态统一改 `toDayKey()`（已接线 6 处：`pi/store.ts::utcDay`、`webhooks/store.ts`、`cache/cache-control.ts::purgeDayKey`、`admin/cloud-usage-handlers.ts`、`app/version/login-log.ts`、`AppCacheApp.tsx`）。**已经是 ISO 字符串**的 `s.slice(0,10)`（`webhooks/events.ts`、`pi/tools.ts`）不改：那是对定长 ISO 的纯字符串截取，语义与 `toDayKey` 等价，也没有时区歧义 |
| ② | `auth_session.expiresAt`、`auth_account.accessTokenExpiresAt` / `refreshTokenExpiresAt`、`auth_verification.expiresAt`、`oauth_*.expiresAt`、`auth_password_setup.expiresAt` | 写入与判断都归 better-auth：它内部 `new Date(x)` 比较，SQL 侧也要比较。`advanced` 配置块（`src/server/auth/better-auth.ts:66-72`）**没有日期序列化选项**，本项目改不了写入 | 不动存储、不迁列；**消费端改用 `unixepoch()` / `toInstant()` / `toEpochMs()`**——格式无论怎么变判断都对。已覆盖 `pruneRetainedLogs`、`password-setup`、`oauth-access`、`account-admin`、`oauth-admin` |
| ③ | 23 张 `ext_*` 的 INTEGER 时间列（19 张毫秒 + 4 张秒级：`ext_content_correction` / `ext_content_review` / `ext_app_announcement` / `ext_content_audit`） | 绝大多数列内一致（整列全毫秒或全秒），不存在 ①② 的 bug；且都是上游表，迁移要重写全部读写路径、与上游长期冲突。**例外**：`ext_content_audit.created_at` 历史上确实混过（审计模块写毫秒、纠错模块写 `T19`，`audit-handlers.ts` 的 `CREATED_AT_MS` 就是为它写的兜底），已并入 D4 迁移归一到 `T19` | 其余不动存储；读侧 `toInstant()` / `toEpochMs()` 按量级判秒/毫秒，跨表算差不会差 1000 倍。**4 张秒级表的单位在此显式登记**，新增代码引用它们时必须经这两个函数 |
| ④ | `webhooks` 31 处 / `themes` 15 处 `CURRENT_TIMESTAMP`（共 73 处） | 产出就是 `YYYY-MM-DD HH:MM:SS` UTC，物理格式与 `T19` 完全一致；差别只在时钟源是数据库 | 存量保留；新代码用 `nowIso()`（可注入时钟，测试能固定时间） |

## 考虑过的选项

- **全项目只留 `T19`**：不选。`auth_*` 由 better-auth 写、`items`（9,506 行）由上游 FeedDb 写 `toISOString()`，要统一得改框架（无配置项）或迁 28,503 个值并重写上游写入路径，收益为 0（这两域本就列内一致）。
- **全项目只留 `ISO`**：不选。`pi_*` 等本项目表的 `T19` 已 100% 一致且被 `(updated_at, id) < (?, ?)` 这类元组比较与索引依赖，换成 `ISO` 要迁全部行与全部比较点。
- **只做读侧兜底、连迁移都不做**：不选。混存已经是 bug（`adminOwner()` 的 `ORDER BY "createdAt" LIMIT 1` 选的是建站第一个账号，混存时选错），不修数据只是让错误继续存在。
- **给 D1 包一层写库代理，把 `Date` 转成 `T19`**：不选。`db.prepare().bind()` 返回的是原生语句对象，代理对象进 `batch()` 会被运行时拒绝；而 `prepare()` 不 bind 直接批量提交的路径拦不住。

## 后果

- **新增**：`src/shared/DateTime.ts`、`migrations/0212_data_normalize_mixed_time_columns.sql`、本 ADR、`tests/unit/datetime-unification.test.ts`。
- **改动**：6 个 store 删本地 `nowIso` 改引 shared（`book-chapter` / `book-info` / `fang-yao` / `ming-ci` / `yao-alia` / `zhong-yao`）；`pi/store.ts` 改 re-export；`feed/settings-store.ts` 显式写 ISO；`auth/account-admin.ts` / `auth/oauth-admin.ts` 的 `isoDate` 收敛到 `toInstant`；`auth/admin-owner.ts` / `auth/oauth-access.ts` / `auth/password-setup.ts` / `tcm/app-account-binding.ts` / `maintenance.ts` 的比较与排序改解析函数；6 处日键改 `toDayKey`；5 个前端文件的 6 处手写 `replace(" ", "T") + "Z"` 改走 `toInstant` / `toEpochMs` / `formatAdminDbDateTime`（`pi/piFormat.ts`、`pi/PiRuleTab.tsx`、`pi/PiTaskTab.tsx`、`pi/PiRuleHistoryDialog.tsx`、`themes/ThemesApp.tsx`）。
- **数据**：10 列 218 个值归一到各自域格式；迁移表达式对已是目标格式的值是恒等变换，可重放。**本地实例 `ctwh-881019-xyz` 已于 2026-11-22 应用**：`d1_migrations` 增至含 `0212_data_normalize_mixed_time_columns.sql`，只读探针确认 10 列各自只剩一种长度（9 列全 24、`ext_content_audit.created_at` 全 19），218 个值无增减，无 1970 异常年份，重跑报 `No migrations to apply`。**远程 D1 待 deploy 时应用。**
- **不变量**：任何列的取值格式此后只有一种；跨域比较走解析函数，字符串分隔符不再参与比较。
- **遗留**：`items`（9,506 行 × 3 列）若将来要迁成 `T19`，须独立一轮（双写 + 回填 + 切读），本 ADR 不做；`FeedDb` 内 4 处 `new Date().toISOString()` 属上游写法，保留。
