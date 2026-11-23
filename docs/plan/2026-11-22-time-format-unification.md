# 时间格式统一（已实施）

- **状态**：🔨 进行中 —— 本地实例已应用迁移并验收通过（2026-11-22，见「完成记录」的库侧证据）；**远程 D1 尚未应用**（走 `yarn manage deploy` 流程时自动应用）。代码侧完成。
- **本地已达成**：迁移 0212 应用于实例 `ctwh-881019-xyz`，10 列 218 个值全部收敛到各自域格式（9 列 length=24 ISO、`ext_content_audit.created_at` length=19 T19），时刻未损坏，重跑 `No migrations to apply`。
- **转为 ✅ 的剩余条件**：远程 D1 应用并按同口径探针复核。
- **日期**：2026-11-22
- **性质**：迁移（修存量混存 bug） + 重构（写入口收敛到 1 处） + ADR（约束新代码）
- **关联 ADR**：`docs/novel-cms/adr/0088-unified-time-format.md`（Accepted）
- **关联迁移**：`migrations/0212_data_normalize_mixed_time_columns.sql`

## 一句话结论

全项目 86 张表的时间物理写法实测 5 种，其中 **10 个列在同一列里混存多种写法（218 个值，6 张表）**——这是已经存在的排序 / 范围查 bug，不是观感问题。本方案分两步：①**代码侧已实施**——7 份重复的 `nowIso` 收敛成 1 份、跨格式比较统一改成 `unixepoch()` / `toInstant()` / `toEpochMs()`、立 ADR 把「哪些不统一、为什么、怎么绕开」写死；②**数据侧本地已执行**——迁移 0212 已应用于实例 `ctwh-881019-xyz`，10 列 218 个值收敛到各自域格式（探针复核：9 列全 length=24、`ext_content_audit.created_at` 全 length=19），时刻未损坏，重跑幂等；**远程 D1 待 deploy 时应用**。

## 背景与问题

### 5 种写法（实测，非推断）

扫全部 **25 个模块、86 张表、111 个有值时间列**：

| 代号 | 实际值 | 物理形态 | 覆盖范围 |
|---|---|---|---|
| `T19` | `2026-11-22 03:41:23` | TEXT 19 字符，空格分隔，UTC | `pi_*` 13 张、6 个 store 模块、`webhook_*`、`ext_*` 的 TEXT 列 |
| `ISO` | `2026-09-22T03:57:25.158Z` | TEXT，带 `T`/`Z`/毫秒 | `items`（9,506 行）、`pages`、`channels`、`settings`、`auth_*`、`oauth_*` |
| `T23` | `2026-10-17 07:05:00.639` | TEXT 23 字符，空格分隔带毫秒 | D1 绑定 `Date` 对象时产生（better-auth 部分路径） |
| `INT13` | `1793367025823` | INTEGER 毫秒 | 19 张 `ext_*` 表 |
| `DATE` | `2026-10-23` | TEXT 纯日期 | 3 个日聚合键 |

### 混存列与实测分布

| 表.列 | 声明类型 | 混存格式 | 非空值 | 目标域 |
|---|---|---|---|---|
| `settings.created_at` | TIMESTAMP | `T19`×13 + `ISO`×1 | 14 | ISO |
| `settings.updated_at` | TIMESTAMP | `T19`×8 + `ISO`×5 + `INT13`×1 | 14 | ISO |
| `channels.created_at` | TIMESTAMP | `ISO`×10 + `T19`×3 | 13 | ISO |
| `channels.updated_at` | TIMESTAMP | `T19`×10 + `ISO`×3 | 13 | ISO |
| `pages.created_at` | TIMESTAMP | `T19`×2 | 2 | ISO |
| `pages.updated_at` | TIMESTAMP | `T19`×1 + `ISO`×1 | 2 | ISO |
| `auth_session.createdAt` | DATE | `ISO`×92 + `T23`×1 | 93 | ISO |
| `auth_account.createdAt` | DATE | `ISO`×8 + `T19`×1 | 9 | ISO |
| `auth_account.updatedAt` | DATE | `ISO`×6 + `T23`×1 + `INT13`×1 + `T19`×1 | 9 | ISO |
| `ext_content_audit.created_at` | TIMESTAMP | 本实例 `T19`×49；历史上有过毫秒写法 | 49 | T19 |

合计 **218 个值 / 6 张表**。最后一行是复核时补进来的：`audit-handlers.ts` 的 `CREATED_AT_MS` 注释明写「`created_at` was written in two shapes over time: epoch milliseconds by the audit module, and `YYYY-MM-DD HH:MM:SS` by the correction module」，本实例 49 行已全是 `T19`（当前两个 INSERT 都不显式写该列，走 `DEFAULT CURRENT_TIMESTAMP`），所以这段 UPDATE 对本实例是恒等变换，只在老实例上清遗留毫秒值。

### 为什么混存是 bug

字典序比较在**第 11 个字符**分岔：空格 `0x20` < `T` `0x54`，于是 `T19` 永远排在 `ISO` 前面，与真实时间无关。已确认的真实后果：

- `src/server/auth/admin-owner.ts` 的 `ORDER BY "createdAt" LIMIT 1` 用来选「建站第一个账号」——列内混存时选到错的人；
- `listAccountSessions` / `listOAuthClients` 的 `ORDER BY "createdAt" DESC` 次序错乱，最新会话 / 最新应用排不到最前；
- `pages` 列表的 `updated_at` 游标分页（`WHERE (updated_at < ? OR ...)`）会出现「翻不到 / 重复」的边界。

### 写入侧：一个源、七份重复

`nowIso()` 有 7 份定义：`book-chapter` / `book-info` / `fang-yao` / `ming-ci` / `yao-alia` / `zhong-yao` 各 1 份（字面完全相同）+ `pi/store.ts` 1 份包装。没有任何机制保证它们一致，要改格式得改 7 处。

## 决策（写进 ADR-0088）

1. **D1 两个存储域，域内锁死单一格式**：
   - 本项目域（`pi_*`、`webhook_*`、6 个 store 表、`ext_*` 的 TEXT 列）→ **`T19`**；
   - 上游 / 框架域（`items` / `feeds` / `pages` / `channels` / `settings` / `auth_*` / `oauth_*`）→ **`ISO`**。
   依据是**写入方归属**：能自己控制的写 `T19`（定长、可字符串比较、走索引），管不了的沿用写入方的格式。改上游/框架只会换个方向继续被污染。
2. **D2 单一入口 `src/shared/DateTime.ts`**：`toIso` / `nowIso`（产 `T19`）、`nowInstant`（产 ISO）、`toInstant`（任意存量写法 → ISO）、`toEpochMs`（→ 毫秒）、`toDayKey`（日聚合键）、`dbTimeToIsoSql` / `dbTimeToT19Sql`（SQL 表达式，与迁移共用）、`MIXED_TIME_COLUMNS`（混存清单 + 各自目标域）。
3. **D3 跨域不许猜格式**：SQL 排序 / 范围比较一律 `unixepoch()`（`ORDER BY` 再加 `IS NULL` 把脏值排后，否则 `ASC LIMIT 1` 会选中解析失败的行）；JS 读取一律 `toInstant()` / `toEpochMs()`（**禁止** `new Date(值)`，不带时区后缀的写法会被按运行时本地时区解释）；展示一律 `formatAdminDbDateTime`。
4. **D4 迁移只动混存列**：10 列 218 个值归一到各自域的格式，表达式与 `dbTimeToIsoSql()` / `dbTimeToT19Sql()` 逐字同源，由单测读文件比对 + 内存库实跑。
5. **D5 写入端同步**：`settings-store.ts` 不再依赖 `DEFAULT CURRENT_TIMESTAMP`，显式写 ISO。
6. **D6 排序与过期判断改解析不改数据**：`admin-owner` / `account-admin` / `oauth-admin` / `app-account-binding` / `maintenance`（`auth_session.expiresAt`）/ `password-setup`（`auth_password_setup.expiresAt`）/ `oauth-access`（`expiresAt` 量级判定）全部换成解析函数。

## 不能统一 / 不值得统一的 4 类（各给做法，不是解释）

| # | 列 | 为什么不统一 | 本次给的做法 |
|---|---|---|---|
| ① | `pi_usage_daily.day`、`webhook_events.budget_day`、`ext_app_login_log.log_date` | 存的是**日聚合键**，不是时刻。改 19 字符会让 `GROUP BY day` 退化成 `GROUP BY substr(day,1,10)`，索引失效 | 保持 `YYYY-MM-DD`，`new Date(x).toISOString().slice(0,10)` 形态统一走 `toDayKey()`（**已接线 6 处**：`pi/store.ts::utcDay`、`webhooks/store.ts`、`cache/cache-control.ts::purgeDayKey`、`cloud-usage-handlers.ts`、`app/version/login-log.ts`、`AppCacheApp.tsx`）；已是 ISO 字符串的 `s.slice(0,10)`（`webhooks/events.ts`、`pi/tools.ts`）保持不变，语义等价且无时区歧义 |
| ② | `auth_session.expiresAt`、`auth_account.accessTokenExpiresAt` / `refreshTokenExpiresAt`、`auth_verification.expiresAt`、`oauth_*.expiresAt`、`auth_password_setup.expiresAt` | 写入与判断都归 better-auth，`advanced` 配置块（`better-auth.ts:66-72`）无日期序列化选项，本项目改不了写入 | **不动存储、不迁列**；消费端全部改用 `unixepoch()` / `toInstant()` / `toEpochMs()`（**已接线 5 处**：`maintenance.ts`、`password-setup.ts`、`oauth-access.ts`、`account-admin.ts`、`oauth-admin.ts`）。`oauth-access` 里解析失败按「已过期」处理，不放行无限期令牌 |
| ③ | 23 张 `ext_*` 的 INTEGER 列（19 毫秒 + 4 秒级） | 绝大多数列内一致，不构成 bug；都是上游表，迁移要重写全部读写路径、与上游长期冲突。**但 `ext_content_audit.created_at` 确实混过**，已被 D4 收进来 | 其余不动存储；`toInstant()` / `toEpochMs()` 按量级判秒/毫秒。4 张秒级表（`ext_content_correction` / `ext_content_review` / `ext_app_announcement` / `ext_content_audit`）的单位在 ADR 显式登记 |
| ④ | 73 处 `CURRENT_TIMESTAMP`（`webhooks` 31、`themes` 15 等） | 产出就是 `T19`，物理格式完全一致，差别只在时钟源 | 存量保留；新代码用 `nowIso()`（时钟可注入） |

## 显示层：存储格式不泄漏到界面

**存储格式与显示格式是两件事**，本次只动前者。界面上的时间一律是 `2026-11-22 14:05:33`（24 小时制、**浏览器本地时区**、固定数字），唯一入口 `formatAdminDateTime` / `formatAdminDbDateTime`（`src/client/admin-date-format.ts`），后台 **31 个文件、39 个调用点**在用（grep 实测）。规则来自 AGENTS.md「管理后台国际化」：**禁止 `toLocaleString` / `Intl`**——它们随 locale 变（英文带 AM/PM、中文不同），同一后台在两台机器上会渲染成两种样子。

所以「10 列 218 个值从 `T19` 改成 `ISO`」这件事**屏幕上完全看不到**：两种写法都先解析成时刻，再按本地时区渲染同一串数字。单测 `describe("显示层…")` 用 5 个用例固定这条（`T19` / `ISO` / `T23` 三种写法渲染结果逐字相等、毫秒与 `Z` 不进界面、24 小时制不随 locale 变）。

三种刻意保留的非 `YYYY-MM-DD HH:MM:SS` 形态：

| 形态 | 例 | 用在哪 | 为什么不统一成完整时刻 |
|---|---|---|---|
| 纯日期 10 字符 | `2026-11-22` | 记忆事实的生效期（`PiMemoryTab`）、笔记日键、日志日聚合 | 用户只关心哪天，多给时分秒是噪音 |
| 相对时间 | `3 分钟前`、`2 小时 15 分钟后` | Pi 规则上次/下次触发、任务截止 | 判断「还要不要做」看差值比看绝对时刻快；超 30 天自动退回绝对时间 |
| 月日文字 | `2026年11月22日` | **前台站点**面向前台读者的 `<time data-microfeed-date-ms>`（`src/scripts/front-site.ts:33`，`Intl.DateTimeFormat("zh-CN")`） | 那是公开页面、读者阅读场景，与后台审计/日志「对齐着看」的要求不同，不受后台规则约束 |

**页面改动**：不需要改显示形态。但复核发现 6 处组件自己拼 `replace(" ", "T") + "Z"`（`piFormat.ts` 2 处、`PiRuleTab` 的 `parseDbTime`、`PiTaskTab` 的 `formatDue` 与超期判断、`PiRuleHistoryDialog` 的 `durationText`、`ThemesApp` 的 `InstalledAt`）——拿到已经带 `T`/`Z` 的 ISO 串会拼成 `...ZZ` 导致解析失败，退化成显示原始串或 `NaN-NaN-NaN`。已全部改走 `toInstant()` / `toEpochMs()` / `formatAdminDbDateTime()`，与 ADR D3「跨域不许猜格式」一致。

## 改动清单

| 文件 | 改什么 |
|---|---|
| `src/shared/DateTime.ts` | **新增**（190 行）：7 份 `nowIso` 的唯一实现 + 5 种写法解析 + 两个 SQL 表达式 + 混存清单 |
| `migrations/0212_data_normalize_mixed_time_columns.sql` | **新增**（73 行）：10 列归一到各自域格式，带 rollback 说明 |
| `docs/novel-cms/adr/0088-unified-time-format.md` | **新增**：两域模型 + 4 类例外与做法 |
| `tests/unit/datetime-unification.test.ts` | **新增**（302 行）：26 个用例（21 个存储/迁移 + 5 个显示层） |
| `src/server/pi/store.ts` | 删本地 `toIso`/`nowIso`，改 import + re-export；`utcDay` 改 `toDayKey` |
| 6 个 store（`book-chapter` / `book-info` / `fang-yao` / `ming-ci` / `yao-alia` / `zhong-yao`） | 各删 1 份本地 `nowIso`，改引 `@/shared/DateTime` |
| `src/server/feed/settings-store.ts` | upsert 显式写 `created_at` / `updated_at` 的 ISO |
| `src/server/auth/account-admin.ts` / `oauth-admin.ts` | 2 份重复 `isoDate` 收敛到 `toInstant`；`ORDER BY` 改 `unixepoch()` |
| `src/server/auth/admin-owner.ts` | `ORDER BY unixepoch(...) IS NULL, unixepoch(...) ASC`（决定「第一个账号是谁」） |
| `src/server/auth/oauth-access.ts` | 删本地 `timestampMs` 量级判定，改 `toEpochMs`；解析失败按过期处理 |
| `src/server/auth/password-setup.ts` | `"expiresAt" > ?` → `unixepoch("expiresAt") > unixepoch(?)` |
| `src/server/tcm/app-account-binding.ts` / `src/server/maintenance.ts` | 排序 / 过期比较改 `unixepoch()` |
| `src/server/cache/cache-control.ts`、`webhooks/store.ts`、`admin/cloud-usage-handlers.ts`、`app/version/login-log.ts`、`AppCacheApp.tsx` | 日键改 `toDayKey()` |
| `pi/piFormat.ts`、`pi/PiRuleTab.tsx`、`pi/PiTaskTab.tsx`、`pi/PiRuleHistoryDialog.tsx`、`themes/ThemesApp.tsx` | 6 处手写 `replace(" ", "T") + "Z"` 改走 `toInstant()` / `toEpochMs()` / `formatAdminDbDateTime()`——遇到自带 `Z` 的 ISO 串原来会拼成 `...ZZ` 解析失败 |

## 验证（真实输出）

```
./node_modules/.bin/tsc --noEmit                      → 0 error
vitest run tests/unit/datetime-unification.test.ts    → 26 passed（21 存储/迁移 + 5 显示层）
vitest run tests/unit/pi-scheduling.test.ts           → 59 passed
vitest run tests/unit/server/password-setup.test.ts   → 5 passed
vitest run（10 个受影响的 store / catalog 单测）      → 10 files / 141 passed
yarn migrations:check → OK: 208 migration files — 103 frozen, contiguous from 0108 to 0212
yarn adr:check        → OK: 88 ADR files, 88 unique numbers, 920 production files scanned
```

「迁移在真库上把混存收成目标格式」不是文本比对——单测用 `node:sqlite` 建内存库，塞入 `T19` / `ISO` / `T23` / `INT13` 四种值后直接 `exec()` 迁移文件，断言 10 列全部变成各自目标格式且时刻不变，并逐列比对重跑前后值相同（幂等）。

**远程未做**：远程 D1 尚未应用，走 `yarn manage deploy` 时由部署流程自动应用。本地已于 2026-11-22 应用到实例 `ctwh-881019-xyz` 真库（应用后探针复核结果见「完成记录」）。

**应用命令必须带 `--persist-to` 与实例 `--config`**（`docs/agents/local-env.md` 铁律）：裸 `yarn migrate:local` 只带 `--local`、用根 `wrangler.jsonc`（无 `database_id`），会写进 `.wrangler/state/v3/` 下的**平行陈旧库**，dev server 读不到——该文档记载过因这条踩坑反复失败三轮。另有一坑：**工作目录必须在实例目录内**，从项目根用绝对路径传 `--config` 会报 `No configuration file found`（`configFileType: "none"`）。

```bash
cd .microfeed/instances/ctwh-881019-xyz
W="D:/git/AiCode/microfeed/node_modules/.bin/wrangler"
PERSIST="$(pwd)/local-state" CFG="$(pwd)/wrangler.jsonc"
"$W" d1 migrations apply FEED_DB --local --persist-to "$PERSIST" --config "$CFG"   # 本地实例真库
yarn manage deploy                                                                  # 远程（部署流程内应用）
```

执行前先备份 D1 目录（归一不可逆，rollback 只能按备份恢复）：本轮备份在 `/tmp/mf-d1-backup/d1-20261122-134314`（76M）。

应用后用只读探针复核（按 `typeof` / `length` 分组，10 列应各自只剩一种长度）：

```sql
SELECT length(updated_at), COUNT(*) FROM settings WHERE updated_at IS NOT NULL GROUP BY 1;
-- 期望：14 值全部 length=24（ISO），不再出现 13 / 19
```

## 风险与遗留

| 风险 | 缓解 |
|---|---|
| 迁移误伤（秒级值被当毫秒除以 1000 变 1970） | 按量级判（`CAST(col AS INTEGER) >= 100000000000`），不是按长度猜；不可解析的值 `COALESCE` 保留原值不写 NULL |
| `ORDER BY unixepoch()` 让脏值排最前 | `admin-owner` 加 `unixepoch(...) IS NULL` 前置排序键；其余列当前无脏值 |
| better-auth 以后再写 ISO / T23 | 不靠数据格式，靠 `unixepoch()` / `toInstant()` / `toEpochMs()` 解析——格式变化不影响正确性 |
| `items` 9,506 行仍是 ISO | 列内 100% 一致，无 bug；若将来要迁 `T19`，须独立一轮（双写 + 回填 + 切读），ADR 已记为遗留 |

## 完成记录

- **已做（代码侧）**：27 个已跟踪文件改动（+116 / −126）+ 5 个新文件（`DateTime.ts` 190 行、迁移 73 行、单测 302 行、ADR 46 行、本 plan）。
- **已做（数据侧 · 本地）**：2026-11-22 应用迁移 0212 到实例 `ctwh-881019-xyz` 真库，执行前已备份 D1 目录到 `/tmp/mf-d1-backup/d1-20261122-134314`（76M）。
- **未做（数据侧 · 远程）**：远程 D1 尚未应用，走 `yarn manage deploy` 时由部署流程自动应用。
- **代码侧证据**：
  - `./node_modules/.bin/tsc --noEmit` → EXIT 0（无输出）
  - `./node_modules/.bin/eslint`（6 个改动的前端文件 + 单测）→ EXIT 0（无输出）
  - `vitest run tests/unit/datetime-unification.test.ts` → `Test Files 1 passed / Tests 26 passed`
  - `vitest run tests/unit/datetime-unification.test.ts tests/unit/pi-scheduling.test.ts tests/unit/server/password-setup.test.ts` → `3 files / 90 passed`
  - `vitest run`（10 个受影响的 store / catalog 单测）→ `10 files / 141 passed`
  - `yarn migrations:check` → `OK: 208 migration files — 103 frozen (0001–0107, names verified against the snapshot), contiguous from 0108 to 0212.`
  - `yarn adr:check` → `OK: 88 ADR files, 88 unique numbers, 920 production files scanned.`
  - `git diff --check` → 无输出
- **数据侧证据（本地真库，只读探针，证明功能已达成）**：
  - 执行前基线：`d1_migrations` 最后一条 `0211_schema_pi_notification.sql`，`0212` 计数 `0`；10 列长度分布混存（`settings.updated_at` = 13×1 / 19×8 / 24×5；`auth_account.updatedAt` = 13/19/23/24 各若干）。
  - 应用输出：`wrangler d1 migrations apply` → `0212_data_normalize_mixed_time_columns.sql ✅`，`11 commands executed successfully`（1 条登记 + 10 条 UPDATE）。
  - 执行后：10 列全部单一格式——`settings.created_at/updated_at`、`channels.created_at/updated_at`、`pages.created_at/updated_at`、`auth_session.createdAt`、`auth_account.createdAt/updatedAt` 各自 `(24, N)`（14/14/13/13/2/2/93/9/9 值）；`ext_content_audit.created_at` = `(19, 49)`。合计 **218 个值，与执行前完全一致**（无增删）。
  - 时刻未损坏：抽样 `settings.created_at` = `2026-09-14T03:09:12.000Z`、`auth_account.createdAt` = `2026-09-14T03:27:27.557Z`、`auth_session` 范围 `2026-10-11…2026-11-21`；各列年份分布 2024–2026，**无 1970**（证明没有把秒级值当毫秒除 1000）。
  - `adminOwner()` → `xi.ernest@gmail.com`（`2026-09-14T03:27:27.557Z`），与建站首个用户一致。
  - 幂等：重跑 `wrangler d1 migrations apply` → `✅ No migrations to apply!`。
- **打回与复核记录**：2026-11-22 用户抽查 —— 「日期修复这个方案执行了吗，没有开始，为什么说完成了」。打回原因：把「代码写完 + 单测通过」当成「功能完成」，而本功能的核心目标是**修存量混存数据**，数据没动即目标未达成。状态从 ✅ 回滚为 🔨；随后用户授权执行，本地应用并通过上述库侧证据，状态据实回升到「本地已完成、远程待部署」。
- **结果**：写库时间收敛到 1 份实现；跨格式比较改解析函数；显示层 6 处手写补 `Z` 收口；本地真库 10 列 218 个混存值已归一（bug 在本地消除），远程待部署。
- **遗留**：远程 D1 未应用（deploy 时自动）；`items` 9,506 行 ISO 未迁移（ADR 记为独立一轮）；`rbac/UsersApp` 之外无其它已知格式问题。
