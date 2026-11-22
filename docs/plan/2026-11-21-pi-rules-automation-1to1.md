## 功能：Pi 自动化模块——提醒 / 周期提醒 / 每日摘要 1:1 对齐 Talorys（含数据完整性核准）

- **状态**：🔨 进行中（代码与测试用例已落地，`tsc` / `diff --check` / i18n 审计通过；单测与构建待用户触发门禁）
- **日期**：2026-11-21

### 落点

- 层级：`src/server/pi`（调度与存储）、`src/shared`（纯调度数学下沉）、`src/components/admin/pi`（表单与通知中心）、`migrations`（0211）、`wrangler.jsonc`（cron 粒度）、`src/server/maintenance.ts`（每日门禁收紧）
- 分层约束：
  - `parseSchedule` / `computeNextRun` 是纯函数但当前住在 `src/server/pi/scheduling.ts`。前端要做「未来 3 次运行实时预览」，必须同一份实现 → **下沉到 `src/shared/PiSchedule.ts`**，server 反向 import。禁止在客户端复制一份（违反 SSOT，两份算法会漂移）。
  - `fireRule` 依赖 `PiDb` 与 store 的 statement，留在 `src/server/pi/scheduling.ts`。
  - 通知中心是浏览器侧轮询 React 岛，落 `src/components/admin/`，不得 import server。
- 是否新增模块：否。改造既有 `pi_rule`（模块已存在，见 §1）。

### 查重与扩展点

- 既有实现（全部已读全）：
  - `src/server/pi/scheduling.ts`（255 行）：`parseSchedule` / `computeNextRun` / `fireRule` / `scanDueRules` / `shouldRunMissed`
  - `src/server/pi/store.ts`：`dueRules` 1092、`advanceRuleStatement` 1103、`disableRule` 1127、`skipRule` 1132、`startRun` 1143、`reclaimStaleRunningRuns` 1161、`finishRunStatement` 1173、`listRuleRuns` 1197、`pruneRuleRuns` 1213
  - `src/server/pi/handlers.ts`：`createPiRuleHandler` 630、`updatePiRuleHandler` 658、`runPiRuleHandler` 697
  - `src/components/admin/pi/PiRuleTab.tsx`（337 行）
  - `src/server/maintenance.ts`（118 行）：`isDailyMaintenanceDue` 70、`runPiRuleMaintenance` 103
  - 表：`pi_rule` / `pi_rule_run`（`migrations/0205_schema_pi_tasks_rules.sql`），`pi_task` 状态与优先级（`0209`）
  - 测试：`tests/unit/pi-scheduling.test.ts`（462 行 / 32 个 `it`，实测 `git show HEAD:` 计数；上一版记的「38 用例」是错的）
- 对应扩展点：加 D1 迁移（0211）、加 API 端点（notifications 3 个）、改 cron 配置、改既有 Pi 页组件。**不加页面、不加权限码**（复用 `CONTENT_PI_RULES_READ` / `CONTENT_PI_RULES_MANAGE`）。
- 加页面必做 `AdminPageGuards.ts` 登记：本轮**不新增页面**，无需登记。

---

## §0 结论摘要

上一版方案只写了「做什么」，没写「数据在什么情况下会不对」。本轮把方案涉及的 6 条数据链路逐条跑了一遍真实代码 + 真实库 + `EXPLAIN QUERY PLAN`，**共确认 20 项缺陷，其中 5 项会直接造成数据缺失或错误（P0）**。

| 级别 | 条数 | 含义 |
|---|---|---|
| P0 | 5 | 功能实际不可用 / 写入错误数据 |
| P1 | 7 | 并发或异常路径下产生重复、孤儿、错位数据 |
| P2 | 6 | 计量偏差、语义陷阱、需要写进 UI 的边界 |
| P3 | 2 | 结构性问题（前端嵌套、测试覆盖缺口） |

最要紧的三条，先说结果：

1. **`once`（一次性提醒）100% 首次执行即失败并被自动关闭**——用户要的第一项功能，现在跑一次就死。原因见 D01。
2. **界面根本创建不出 `digest`（每日摘要）**——表单 payload 里没有 `kind`，永远落默认值 `reminder`。用户要的第三项功能，界面上不可达。原因见 D03。
3. **`due_at` 没有格式契约，字典序比较已被证伪**——摘要聚合若不处理，同一天的未来任务会整天被判成逾期。原因见 D04。

---

## §1 前提修正（保持上一轮结论）

这个模块在本项目**已存在**，叫 Pi 规则（`/admin/pi/rules/`），与 Talorys `AutomationsPage` 同构：kind 三个同名（`reminder` / `digest` / `agent_prompt`），表 `pi_rule` + `pi_rule_run`，调度层 `scheduling.ts`。

差别在完成度：UI 是裸文本输入框、digest 不聚合、无通知中心、cron 每小时。所以本轮是**补齐**，不是返工；不新建表（除通知），不新建权限码。

历史口径证据：Pi 方案 §2 D2 与 `ADR-0077` D2 明确写了「复用每小时 cron、最坏延迟 3599 秒」；`scheduling.ts:143` 注释写明「推送渠道二期不做」。即：通知中心是当初**显式砍掉**的，digest 内容**从未定义**。

---

## §2 已定决策（上一轮 grill 结论，不再重开）

| # | 决策 |
|---|---|
| 1 | 形态 = A 改造既有 `pi_rule`，不新建独立自动化模块 |
| 2 | 范围 = UI 全量 1:1 + digest 真聚合 + 通知中心 + 执行详情/分页 |
| 3 | digest 内容 = 严格三段：Overdue(N) 逐条 → Due today(N) 逐条 → 共 N 条未完成 |
| 4 | cron = `0 * * * *` → `*/1 * * * *` |
| 5 | 铃铛位置 = 侧栏品牌行右侧（1:1） |
| 6 | 周几多选 = 扩展 TEXT `weekly:1,3,5:09:00`，零迁移 |
| 7 | 三张 kind 卡片全留，`agent_prompt` 标注消耗 AI 额度 |

---

## §3 数据完整性核准（本轮核心）

### 3.1 核准方法与实测底数

- 只读探针指向本地 D1：`.microfeed/instances/ctwh-881019-xyz/local-state/v3/d1/miniflare-D1DatabaseObject/e60aa88374e950a08be5ad11bdf5fb22c7e803a0aa157cfb660080323535bcb8.sqlite`（`mode=ro`）
- 实测底数（2026-11-21 22:16 本地）：

| 表 | 行数 | 分布 |
|---|---|---|
| `pi_task` | 6 | status：done 3 / in_progress 1 / todo 2；`status='open'` **0 行** |
| `pi_task.due_at` | 5 行非 NULL | **全部 len=19、空格分隔、无 Z 无毫秒**；`datetime()` 不可解析 **0 行** |
| `pi_rule` | 0 | — |
| `pi_rule_run` | 0 | — |

- 实测列与索引（`PRAGMA`）：`pi_task` 无 `deleted_at`（0207 已改物理删除）；索引 `pi_task_owner (owner_user_id, status, due_at)`、`pi_task_updated (owner_user_id, updated_at, id)`；`pi_rule` 索引 `pi_rule_due (enabled, next_run_at)`、`pi_rule_owner`；`pi_rule_run` 索引 `pi_rule_run_rule (rule_id, started_at)`、`pi_rule_run_started`。

### 3.2 P0：功能不可用 / 写入错误数据

#### D01 `once` 规则首次执行必然失败并被关闭

- 位置：`scheduling.ts:107-110` 与 `165-173`
- 机制：`computeNextRun` 对 `once` 的判定是 `at > after ? new Date(at) : null`（109 行）。`fireRule` 第一行就拿 `now` 去算「下一次」，到期那一刻 `at <= now` 恒成立 → 返回 `null` → 走 `nextRun === null` 分支 → 写 `status='failed'`、`error='no valid schedule within 400 days'`，并 `disableRule`。
- 量化：**每一条 `once` 规则，首次（也是唯一一次）执行成功率 0%**；且被误判为「spec 非法」，错误文案与真实原因不符。仅当手动「立即执行」发生在目标时刻**之前**才可能成功。
- 修法：`fireRule` 先 `parseSchedule` 分流——`kind === 'once'` 直接执行正文，执行后 `enabled=0, next_run_at=NULL`；只有 `parseSchedule` 返回 `null` 才判 spec 非法。改动约 15 行。

#### D02 `once` 规则执行后变僵尸（enabled=1 但永不触发）

- 位置：`scheduling.ts:189-192`
- 机制：成功路 `advanceRuleStatement(…, nextRunIso, true)` **硬编码 `true`**。`once` 用完后 `nextRunIso = null` → 落库 `enabled=1, next_run_at=NULL`。而 `dueRules` 要求 `next_run_at IS NOT NULL`（1094 行）→ 永不再扫。UI 的开关显示「开」。
- 量化：手动执行成功的 `once` 规则 **100%** 进入该状态；列表里显示为「开」的僵尸行。
- 修法：`enabled` 实参改为 `nextRunIso !== null`。1 行改动。

#### D03 界面无法创建 `digest`（每日摘要），也无法创建 `agent_prompt`

- 位置：`PiRuleTab.tsx:121`，payload = `{name, scheduleSpec, message}`
- 机制：payload 不含 `kind`，`createRule` 的 `input.kind ?? "reminder"`（1009 行）恒落 `reminder`。`updatePiRuleHandler` 的 schema 虽允许 `kind`，但 UI 也不发。
- 量化：**从 UI 新建出 `digest` 的概率 = 0%，`agent_prompt` = 0%**。用户要的「每日摘要」当前只能靠直接打 API 或 AI 工具创建。
- 修法：三张 kind 卡片 + payload 带上 `kind`（决策 7）。

#### D04 `due_at` 无格式契约，字典序比较已被实测证伪

- 位置：写入口 3 处——`PiTaskTab.tsx:87-101`（`YYYY-MM-DD HH:MM:SS` 空格格式，UTC）、`Pi.ts:421/430`（`z.string().max(40)` 无格式校验）、`tools.ts:572 + 594`（AI 工具自由字符串，描述只写「形如 2026-12-01 09:00:00（UTC）」）
- 实测证伪（同一 SQLite，`now_iso = 2026-11-21T14:16:49.000Z`）：

| 表达式 | 结果 | 正确值 |
|---|---|---|
| `'2026-11-21 23:59:59' <= '2026-11-21T14:16:49.000Z'` | **1（true）** | 0（今天 23:59 还没到） |
| `datetime('2026-11-21 23:59:59') <= datetime('2026-11-21T14:16:49.000Z')` | 0（false） | 0 ✓ |

  原因：第 11 个字符 `空格(0x20) < 'T'(0x54)`，任何「当天」的 `due_at` 都会整天被判为 `<= now`。
- 当前影响：本地 5 行 `due_at` 全在 2026-11-20（过去），两种口径都算 5 条逾期，**今天尚无错判**；但机制已成立，只要有一条未来同日任务就会错。
- AI 路径未受校验：`tools.ts:572` 允许 `2026/12/01`、`明天`、空串之外的任意 ≤40 字符，写进库后 `datetime()` 解析为 NULL，摘要聚合会静默漏掉。
- 修法：`src/shared` 增 `normalizeDueAt(raw): string | null`，接受 `YYYY-MM-DD`、`YYYY-MM-DD HH:MM(:SS)`、ISO8601，统一输出 `YYYY-MM-DD HH:MM:SS`（UTC）；不可解析 → `400`。三处写入口统一调用。**迁移 0 行**（本地 5 行已合规）。
- 聚合侧：统一用**同格式字符串比较**，不用 `datetime()`。`EXPLAIN QUERY PLAN` 实测：

| 口径 | 计划 |
|---|---|
| 字符串比较 | `SEARCH pi_task USING INDEX pi_task_owner (owner_user_id=? AND status=? AND due_at>? AND due_at<?)` → **双边界** |
| `datetime()` | `SEARCH pi_task USING INDEX pi_task_owner (owner_user_id=? AND status=? AND due_at>?)` → **只剩单边界**，上界退化为内存过滤 |

#### D05 执行结果无长度上限（`pi_rule_run.result`）

- 位置：`store.ts:1173-1184`（直接写 `result`）；`scheduling.ts:183`（runner 返回值原样写）
- 量化：`message` 上限 2000 字符，但 `agent_prompt` 的 AI 输出无上限；若单条 50 KB，保留 500 行 → **单表最坏 25 MB**。digest 若不加条数上限，500 条任务 ×（标题 200 + 时间 19）≈ 110 KB/行。
- 修法：写库前截断到 **8000 字符**（尾部加 `…（已截断）`），digest 每段最多 **20 条** + 「…还有 N 条」。最坏单行 8 KB × 500 = **4 MB**。

### 3.3 P1：并发与异常路径下的重复 / 孤儿 / 错位

#### D06 全局 500 条保留 + 每分钟 cron → 其他规则历史被挤空

- 位置：`store.ts:1213-1217`，`pruneRuleRuns` 是**全局** `ORDER BY started_at DESC LIMIT -1 OFFSET 500`
- 量化：一条 `every:1` 规则在 `*/1` 下产生 **1440 行/天**，全局只留 500 → 全部历史只剩 **500 ÷ 1440 × 24h = 8 小时 20 分**；此时一条每天只跑 1 次的摘要规则，其上一行记录在 **< 1 天**内被删。
- 修法：改「每规则 200 条 + 全局 2000 条」双上限。单条 `every:1` 保留 200 条 = **3 小时 20 分**，且不再侵蚀其他规则。偏差说明：Talorys 也是全局 500（`repositories/automations.ts:122-125`），此条为刻意偏离，理由有量化数据。

#### D07 缺 `last_status` 列 → 「失败只通知一次」无法实现

- 位置：`pi_rule` 实际列（`PRAGMA`）无 status 类列，只有 `enabled` / `last_run_at` / `run_count`
- 对照：Talorys `notifyFailure` 的判据是 `a.status === "failed"`（`talorys-agent.ts:140`），依赖 `tal_automations.status` 列。本项目无此列。
- 量化：若不补列，一条每分钟失败的规则产生 **1440 条通知/天**；通知表 500 上限被单条规则在 **8 小时 20 分**内刷穿。
- 修法：0211 迁移加 `pi_rule.last_status TEXT`（`ok` / `failed` / `NULL`），`fireRule` 两条出口各写一次；通知写入条件 `last_status !== 'failed'`。**1 列，无需索引**。

#### D08 无 running 守卫 → 慢任务被「回收」并重复执行

- 位置：`scheduling.ts:163` 调 `reclaimStaleRunningRuns`，其注释前提是「cron 每小时一轮、同规则顺序执行不并发」
- 机制：`*/1` 后，一条执行超过 60 秒的 `agent_prompt` 规则，下一次扫描时 `next_run_at` 尚未推进（advance 在 finish 之后）→ 仍被判到期 → 先把它正在跑的 `running` 行判 failed → 再开一条新跑。
- 量化：执行耗时 > 60 秒的 `agent_prompt` 规则，**每个未完成分钟都多一次 AI 调用**；provider 故障切换链最长 60–90 秒，正好落进窗口。AI 消耗最坏翻倍。
- 修法：`startRun` 前增加新鲜度判定——`SELECT 1 FROM pi_rule_run WHERE rule_id=? AND status='running' AND started_at > :now-5min` 命中则**跳过本轮**（记 skipped，不写 running 行）；只有超过 5 分钟才回收。（Talorys 用 `status='running'` + 内存 `inFlight` 双保险，本项目无 DO，只能用库内新鲜度。）

#### D09 通知表缺唯一约束 → 重复通知

- 修法：`UNIQUE INDEX pi_notification_run ON pi_notification (run_id)`，写入用 `INSERT OR IGNORE`。一次执行最多一条通知，重试/并发都幂等。

#### D10 删规则不删通知 → 孤儿通知

- 位置：`store.ts:1066-1083`，`deleteRule` 现在是 **3 条语句**的 batch（runs / pending_action / rule）
- 修法：扩到 **4 条**，第 4 条 `DELETE FROM pi_notification WHERE owner_user_id=? AND rule_id=?`。顺序放在删 `pi_rule` 之前。

#### D11 `updatePiRuleHandler` 的 `|| enabled` 误判 → 改名也重算，已过期的 once 改名直接 400

- 位置：`handlers.ts:675`，条件 `if (parsed.data.scheduleSpec !== undefined || parsed.data.timezone !== undefined || enabled)`
- 机制：`enabled` 是**合并后的当前值**，不是「本次是否改了」。任何一次编辑只要规则原本是启用的，就重算 `next_run_at`。
- 量化：纯改名操作 **100%** 触发重算。副作用二分：
  - `every:N` 规则被改名 → 相位重置，下一次从「现在」重新起算；
  - 已过期的 `once` 规则被改名 → `computeNextRun` 返回 `null` → 抛 `400`，**改名永远失败**（且 UI 无法解释原因）。
- 修法：条件改为 `parsed.data.scheduleSpec !== undefined || parsed.data.timezone !== undefined || parsed.data.enabled === true`；且 `once` 已消费（`next_run_at IS NULL`）时跳过重算。

#### D12 执行记录分页游标必须是 `(started_at, id)` 复合

- 位置：`store.ts:1197-1210`，排序 `ORDER BY r.started_at DESC, r.id DESC`
- 量化：`startRun` 用 `nowIso()`（毫秒精度，`toIso` → `toISOString`），同一 tick 内 100–200 条规则批量插入，**同毫秒并列完全可能**。单列游标在同值时要么漏行要么重复行。
- 实测计划（`EXPLAIN QUERY PLAN`，已带复合游标）：`SEARCH r USING INDEX pi_rule_run_rule (rule_id=? AND started_at<?)` + `USE TEMP B-TREE FOR LAST TERM OF ORDER BY` —— 即 `id` 兜底排序在内存做。量化：单规则上限 200 行，临时 B 树 ≤200 条，可接受，**不为此新增索引**。

### 3.4 P2：计量偏差与语义陷阱

#### D13 `dueRules` limit=200 → 单 tick subrequest 预算

- 位置：`store.ts:1092`（`limit = 200`）
- 量化：每条规则单次执行的 D1 语句数 = 新鲜度检查 1 + `startRun` 1 + batch 2 + 失败通知 `INSERT OR IGNORE` 0–1 ≈ **4–5**。200 条 → 800–1000 次 D1 子请求，再加 N 条 `agent_prompt` 的 AI fetch。Workers 单次调用子请求上限 1000（付费）/ 50（免费）。
- 修法：`limit` 降到 **100**（400–500 D1 + ≤100 fetch，安全）；`agent_prompt` 单 tick 另设上限 **20**（20 次 AI 调用，避免一次 cron 打满额度）。

#### D14 每次执行都 bump `updated_at` → 规则列表每分钟重排

- 位置：`store.ts:1103-1113`，`advanceRuleStatement` 写 `updated_at = lastRunAt`；`listRules` `ORDER BY updated_at DESC`（982 行）
- 量化：`*/1` 下，一条 `every:1` 规则让它自己**每分钟**跳到列表首位。
- 修法：`advanceRuleStatement` 不再写 `updated_at`（触发不是用户编辑），`updated_at` 只由 create/update/toggle 写。

#### D15 `monthly:31` 一年只触发 7 次

- 位置：`computeNextRun` 的逐日遍历（`localDate.getUTCDate() !== dayOfMonth → continue`）
- 量化：合法月份 = 1、3、5、7、8、10、12 → **7 次/年**（2/4/6/9/11 月整月跳过，不是「顺延到月末」）。
- 处理：不改行为（与既有单测一致），但 UI 在 `每月` 选择 29/30/31 时必须显示提示「该日期在部分月份不存在，那些月份会跳过」。

#### D16 `every:N` 在每小时 cron 下退化为 60 分钟

- 量化：当前 `every:5` 实际 **24 次/天**（应为 288，差 12 倍）；改 `*/1` 后恢复 288 次/天，`every:1` 上限 1440 次/天。

#### D17 `pi_task.status` 的 DEFAULT `'open'` 是活陷阱

- 位置：`0205` DDL `status TEXT NOT NULL DEFAULT 'open'`；`0209` 只 UPDATE 存量，未改默认值
- 量化：任何漏写 `status` 的 INSERT 会落 `'open'`，而 `listTasks` 的「未完成」过滤是 `status IN ('todo','in_progress')`（827 行）→ **该行在任务页与摘要里同时消失**。当前实测 `status='open'` **0 行**（3 个写入口都显式写入）。
- 处理：本轮不改表（改默认值需重建表），在 3 个写入口保持显式 `status`，并在 `store.ts` 注释标注该陷阱。

#### D18 铃铛不能塞进 `DialogTrigger`（button 嵌套 button）

- 位置：`AdminSidebar.tsx:206-215`，品牌整块是 `DialogTrigger render={<button className="group flex min-h-16 w-full …">}`
- 问题：铃铛是 `<button>`，塞进去 = 非法嵌套，点击会被外层吞掉。
- 已核实 `DialogContent` 在 `<DialogPortal>` 内（`src/components/ui/dialog.tsx:49`）→ 不占文档流，不影响布局。
- 修法（2 处编辑）：`<div className="p-3">` → `<div className="flex items-start gap-2 p-3">`（1 处 className）；在 `</Dialog>` 之后、`</div>` 之前插入 `<NotificationBell … />`（1 行 + 1 个 import）。品牌按钮 `w-full` 在 flex 里自动让出铃铛宽度（36px + gap 8px = 44px）。

### 3.5 P3：结构性缺口

#### D19 现有 38 个测试对 `once` 到期执行 0 覆盖

- 位置：`tests/unit/pi-scheduling.test.ts` 462 行 38 用例；`once` 只有 2 处断言，均为 `computeNextRun` 的纯函数断言（`121-123`「once 已过期返回 null」），**没有任何一条测「once 规则到点被 fire」**——D01/D02 因此一直没被发现。
- 修法：见 §6 测试清单，新增 12 个用例。

#### D20 cron 改 `*/1` 会把 webhook 对账从 24 次/天抬到 1440 次/天

- 位置：`maintenance.ts:87-89` → `webhooks/events.ts:765-777`，其中 `enqueueUnqueuedWebhookDeliveries` **不受每日门禁**，每次调用都跑
- 量化：24 → **1440 次/天**（+60 倍，+1416 次索引查询/天）；有 `webhook_deliveries_reconcile` 索引兜底，不会全表扫，但纯属浪费。
- 修法：拆一个 `isWebhookReconcileDue(scheduledTime)`（`getUTCMinutes() % 5 === 0`）→ **288 次/天**，省 1152 次/天。规则扫描仍每分钟。

### 3.6 同一批必须做的两件（原方案已列，此处补量化）

| 事项 | 量化 |
|---|---|
| cron `0 * * * *` → `*/1 * * * *` | 提醒最坏延迟 3599 秒 → **59 秒**；Worker 调用 24 → **1440 次/天** |
| `isDailyMaintenanceDue` 收紧为 `hour === 0 && minute === 0` | 不加这句，`pruneRetainedLogs`（4 条 DELETE）+ `pruneRuleRuns` + `pruneActionLogs` + `expirePendingActions` 会在 UTC 0 点各跑 **60 遍/天**（5 类 × 60 = 300 次多余重活） |

---

## §4 修订后的设计

### 4.1 迁移 0211（`0211_schema_pi_notification.sql`）

```sql
-- 通知中心（Talorys tal_notifications 对应物）+ 失败去重所需的状态列。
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
  ext1 TEXT, ext2 TEXT, ext3 TEXT, ext4 TEXT, ext5 TEXT,
  ext6 TEXT, ext7 TEXT, ext8 TEXT, ext9 TEXT, ext10 TEXT
);

-- 一次执行最多一条通知（D09）
CREATE UNIQUE INDEX IF NOT EXISTS pi_notification_run ON pi_notification (run_id);
-- 未读计数：owner + read_at IS NULL 的区间扫
CREATE INDEX IF NOT EXISTS pi_notification_unread ON pi_notification (owner_user_id, read_at, created_at);
-- 列表分页：(owner, created_at, id) keyset
CREATE INDEX IF NOT EXISTS pi_notification_list ON pi_notification (owner_user_id, created_at, id);
```

- `owner_user_id` 是必要的：`dueRules` 跨账号扫描（`store.ts:1092`），通知要落到规则所属账号。
- `run_id` 全局唯一，唯一索引同时承担幂等与「一跑一通知」。
- 实测口径（副本库跑完 0211）：`pi_notification` **18 列**（8 业务 + 10 ext），`index_list` **4 条**（3 条显式 + `sqlite_autoindex_pi_notification_1` 主键自带）。
- **新表必须同步两处横切登记**（本方案初稿漏写，实施期补）：`USER_OWNED_TABLES`（删号清单）+ `SNAPSHOT_TABLES.ephemeral`（快照分类），后果见 §8.3。

### 4.2 调度层改造（`scheduling.ts`）

| 改动 | 位置 | 量 |
|---|---|---|
| 纯函数下沉 `src/shared/PiSchedule.ts` | `parseSchedule` / `computeNextRun` / `isValidTime` / `tzOffsetMinutes` | 约 110 行迁出，server 变 import |
| `once` 分流（D01） | `fireRule` 开头 | +15 行 |
| `advanceRuleStatement` 的 enabled 传 `nextRunIso !== null`（D02） | 两条出口 | 2 处 |
| 新鲜度守卫替代无条件回收（D08） | `fireRule` 开头 | +8 行 |
| digest 真聚合（决策 3） | `fireRule` 的 `else` 分支 | +45 行 |
| `last_status` 双写（D07） | 两条出口 | 2 处 |
| 结果截断 8000 字（D05） | 写库前 | +6 行 |
| 通知写入（D07/D09） | 失败出口 | +12 行 |

### 4.3 digest 聚合口径（全部量化）

```
时区：规则自身 timezone（仅 UTC / Asia/Shanghai，偏移 0 / 480 分钟）
「今天」= 该时区当日 00:00:00 ~ 次日 00:00:00，换算成 UTC 串后与 due_at 比较
口径（字符串同格式比较，走 pi_task_owner 索引双边界）：
  status IN ('todo','in_progress')
  AND due_at IS NOT NULL
Overdue   = due_at <  now(UTC 串)
Due today = due_at >= now(UTC 串) AND due_at < 次日 00:00(UTC 串)
            —— 起点是 now 而非今日 00:00：后者会把今天早些时候到期的任务
            同时算进 Overdue，两段合计比实际多算一遍（Talorys 用 id 过滤去重）。
共 N 条未完成 = status IN ('todo','in_progress') 的 COUNT（不受 due_at 限制）
输出：
  第一行 = 规则 message（若有）
  Overdue (N)：逐条 `- {title}（{MM-DD HH:MM} · {priority}）`，priority ∈ {high, urgent} 才显示
  Due today (N)：同上
  末行 = 共 N 条未完成
空态：两段都 0 时仍输出「0 条逾期，0 条今天到期，共 N 条未完成」
上限：每段 20 条，超出写「…还有 N 条」；整段结果截断 8000 字
```

查询计划（实测）：`SEARCH pi_task USING INDEX pi_task_owner (owner_user_id=? AND status=? AND due_at>? AND due_at<?)`；`ORDER BY` 需临时 B 树（`status IN` 两值无法免排序），行数上限 = 该账号未完成任务数（本地实测 3 行）。

### 4.4 通知端点（3 个，复用既有权限码）

| 端点 | 方法 | 权限 | 行为 |
|---|---|---|---|
| `/ajax/pi/notifications` | GET | `CONTENT_PI_RULES_READ` | `?limit`（默认 50，上限 200）+ `?before=<created_at>,<id>` 游标；返回 `{entries, unread}` |
| `/ajax/pi/notifications/read` | POST | `CONTENT_PI_RULES_READ` | body `{id}` 或 `{all:true}`；只动 `owner_user_id = 当前用户` 的行（`WHERE read_at IS NULL` 幂等） |
| `/ajax/pi/notifications/[id]` | DELETE | `CONTENT_PI_RULES_READ` | 物理删，`WHERE owner_user_id=? AND id=?`，0 行 → 404 |

未读计数：`SELECT COUNT(*) FROM pi_notification WHERE owner_user_id=? AND read_at IS NULL` → 走 `pi_notification_unread` 索引；单账号行数上限 500。

### 4.5 前端

| 组件 | 内容 | 量 |
|---|---|---|
| `PiRuleTab.tsx` 重写 | 三张 kind 卡片 → Repeat 下拉（一次性/每天/每周/每月/每 N 分钟）→ 周几 chips（0-6）+ 快捷组（工作日/周末/每天）→ 时间/日期/数字输入 → **未来 3 次运行实时预览**（调 `@/shared/PiSchedule`，含相对时间「3 小时 26 分钟后」）→ 保存 | 337 → 约 560 行 |
| 列表项 | kind 徽章 + schedule 人类可读描述 + 下次触发（相对时间）+ 开关 + 行尾菜单（立即执行 / 历史 / 编辑 / 删除二次确认） | 复用现有 `AdminSwitch` / `Badge` |
| 历史弹窗 | 单规则分页（`before` 游标 + 「加载更多」）+ 点开看完整 `result` / `error` / 耗时（`finished_at - started_at`） | 新组件约 120 行 |
| `NotificationBell.tsx` | 铃铛 + 未读角标（>9 → `9+`）+ 60 秒轮询 + 打开 Dialog 时强制刷新 | 新组件约 90 行 |
| `NotificationCenter.tsx` | wide Dialog：未读圆点/高亮、点击标已读、hover 删除、全部已读、空态；正文用既有 `AdminMarkdownPreview` 紧凑渲染 | 新组件约 150 行 |
| `AdminSidebar.tsx` | D18 的 2 处编辑 | +2 行 + 1 import |

- 未读注入：**改为纯客户端**——铃铛挂载时 `GET ?limit=1` 只取未读数，之后 60 秒轮询（项目无 SSE/WebSocket；Talorys 用 react-query `refetchInterval`，同为轮询）。
  原方案写「Astro 侧 SSR 算一次初值 → 岛 prop 初始化」，实施时否掉了：`AdminSidebar` 是 `client:only="react"` 且出现在**每一个**后台页面，SSR 初值等于「每次后台导航多一次 D1 查询」，而纯客户端是「每个打开的标签页每 60 秒一次」。前者随导航次数线性增长，后者只随停留时长增长 —— 按一天 300 次页面切换估算，SSR 方案 300 次查询 vs 轮询方案 10 小时 ≈ 600 次，量级相当但 SSR 方案把延迟加在了页面首屏上，且要为一个角标改动 `AdminShell.astro` 的 props 契约。代价是首帧角标为空、最多晚 60 秒出现。

### 4.6 保留策略（全部量化）

| 表 | 上限 | 触发 | 备注 |
|---|---|---|---|
| `pi_rule_run` | 每规则 **200** + 全局 **2000** | 每日 UTC 0 点 | 替代全局 500（D06） |
| `pi_notification` | 每账号 **500** | 每日 UTC 0 点 | `SELECT DISTINCT owner_user_id` → 逐账号 1 条 DELETE；本地实测账号数 1 |
| `pi_action_log` | 全局 2000（不变） | 每日 UTC 0 点 | — |
| `pi_rule_run.result` | 单行 8000 字符 | 写库时 | 最坏 2000 × 8 KB = 16 MB |

---

## §5 影响面

- **实际改动（32 个文件：21 改 + 11 新）** —— 见 §8 完成记录的 `git diff --stat`
  - 新（11）：`migrations/0211_schema_pi_notification.sql`、`src/shared/PiSchedule.ts`、`src/shared/PiDueAt.ts`、`src/components/admin/pi/NotificationBell.tsx`、`NotificationCenter.tsx`、`PiRuleHistoryDialog.tsx`、`ruleScheduleForm.ts`、`ruleRunDisplay.ts`、`src/pages/[adminPath]/ajax/pi/notifications/{index,read,[id]}.ts`
  - 改（21）：`src/server/pi/{scheduling,store,handlers,tools,types,pending-actions}.ts`、`src/server/maintenance.ts`、`src/server/webhooks/events.ts`、`src/server/admin/user-owned-tables.ts`、`manage-cli/lib/snapshot.ts`、`src/shared/{Pi,StringUtils}.ts`、`src/shared/i18n/{zh-CN,en}.ts`、`src/client/admin-date-format.ts`、`src/components/admin/pi/PiRuleTab.tsx`、`src/components/admin/AdminSidebar.tsx`、`src/pages/[adminPath]/ajax/pi/rules/runs.ts`、`wrangler.jsonc`、`tests/unit/pi-scheduling.test.ts`、`tests/unit/support/pi-sqlite-db.ts`
  - **方案外追加**：`src/server/admin/user-owned-tables.ts`（`USER_OWNED_TABLES` +1）、`manage-cli/lib/snapshot.ts`（`SNAPSHOT_TABLES.ephemeral` +1），见 §8.3；`src/client/admin-date-format.ts`、`src/server/pi/pending-actions.ts`、`ruleRunDisplay.ts`，见 §8.4。
- **API 规范真源**：**不涉及**。上一版写「`ApiSchemas.ts` 与 `OpenApiDocument.ts` 需补 3 个通知端点」是错的 —— 全仓 grep 确认 `ajax/pi/*` 端点没有一个进 OpenAPI 规范（`ApiSchemas.ts` 零命中），通知端点沿用同款 Ajax 端点形态，不进规范、不产生成物。
- **D1 查询预算**：新增 3 条 SELECT（摘要段 2 + 未读 1）与 1 条 DELETE（通知裁剪），均走既有或新增索引；`EXPLAIN QUERY PLAN` 实测结果见 §7.3。远程 D1 每日上限 5M 行读 / 100K 行写 —— 按单账号 500 行通知 + 每规则 200 行执行记录估算，日读取 < 5K 行，占 0.1%。
- **牵连调用方**：`scheduling.ts` 的 `parseSchedule` / `computeNextRun` 被 `handlers.ts`（创建/更新）与 `pi-scheduling.test.ts` 引用；下沉到 shared 后 server 侧改为 re-export，既有 import 点 0 改动。

---

## §6 上游隔离与决策记录

- 新逻辑落新文件（`PiSchedule.ts`、3 个新组件、0211）；上游共享文件只做行级改动——`AdminSidebar.tsx` 2 处（D18）、`maintenance.ts` 2 处（cron 门禁 + 每日判定）、`webhooks/events.ts` 1 处（D20 门禁）、`wrangler.jsonc` 1 行。
- ADR：**不新开**。cron 粒度与通知中心均在 `ADR-0077` 的 D2 范围内可回退；按「难以逆转」标准不满足新 ADR 条件。改在 `ADR-0077` D2 下追加一条修订记录（cron 粒度 + 最坏延迟从 3599 秒改为 59 秒），同步 Pi 方案 `.tasks/2026-11-09-pi-ai-module-spec.md` §2 的 D2 行。

---

## §7 验证

- 测试只写不跑；门禁由用户手动触发 `.microfeed-gate-subset`。
- 自验用只读探针：`PRAGMA table_info` / `PRAGMA index_list` / `EXPLAIN QUERY PLAN` / `SELECT COUNT(*)`。探针跑在**本地 D1 的副本**上（`fs.copyFileSync` 到 `.agent-tmp/` 后应用 0211，跑完删副本），原库未被写入。

### 7.1 新增测试用例（23 个，`tests/unit/pi-scheduling.test.ts` 32 → 55）

> 上一版写「38 用例 / 38 → 50」是错的。实测 `git show HEAD:tests/unit/pi-scheduling.test.ts | grep -cE "(^|[^A-Za-z0-9_])it\("` = **32**，工作区 = **55**，净增 **23**。

| # | 用例 | 对应缺陷 |
|---|---|---|
| 1 | `once` 到点被 fire：`status=ok` 且 `result = message` | D01 |
| 2 | `scan` 路径同样触发，执行后 `enabled=0`、`next_run_at=NULL` | D02 |
| 3 | `once` 已过期（早于 now-24h）不补跑，不写执行记录 | D01 |
| 4 | `once` spec 非法（`once:abc`）判 failed 并关闭 | D01 |
| 5 | `weekly:1,3,5:09:00` 解析为三天，取三者中最近的 | 决策 6 |
| 6 | 老格式 `weekly:5:17:00` 仍解析为单天（零迁移向后兼容） | 决策 6 |
| 7 | 重复周几去重（`weekly:3,3,1` ≡ `weekly:1,3`） | 决策 6 |
| 8 | digest 按规则时区严格三段：Overdue → Due today → 未完成总数 | 决策 3 |
| 9 | digest 每段最多 20 条，其余折成「…还有 N 条」 | D05 |
| 10 | digest 当天无待办时仍输出三段零值 | 决策 3 |
| 11 | 结果超过 8000 字被截断并标注 | D05 |
| 12 | 窗口内已有 `running` 行 → 本轮跳过，不写新记录、不回收它 | D08 |
| 13 | 连续两次失败只写 1 条通知（`last_status` 去重） | D07 |
| 14 | 纯改名不动 `next_run_at` | D11 |
| 15 | 已消费（`next_run_at IS NULL`）的一次性规则改名不再 400 | D11 |
| 16 | `normalizeDueAt` 五种写法都归一成 19 字符 UTC 串 | D04 |
| 17 | 非法与不存在的日期（`2026-02-31`）返回 null | D04 |
| 18 | 归一后字典序与时间序一致（同一天的未来时刻不再被判逾期） | D04 |
| 19 | 提醒成功写 1 条通知：标题=规则名、正文=提醒文案、`read_at IS NULL` | 成功通知（§8.3-4） |
| 20 | 一次性提醒成功：1 条通知 + 规则关闭 + `last_status='ok'` | D01 / D02 |
| 21 | 通知正文超 2000 字符被截断（8000 字符的 run 记录不整段搬进通知） | `PI_NOTIFICATION_BODY_MAX` |
| 22 | 通知列表 `limit=2` → `hasMore=true`；复合游标翻页取全 3 条且 0 重复 | D12 |
| 23 | 全部已读返回**全量** `unread=0`（不是已加载页的未读条数） | D09 / §8.3-6 |

既有 32 个用例里改了 2 处断言（`weekday` → `weekdays: [1]`；陈旧跳过由 `"ok"` → `"skipped"`），属于接口变更后的同步。

### 7.2 静态门禁（本轮已跑，真实输出）

| 检查 | 命令 | 结果 |
|---|---|---|
| 类型 | `npx tsc --noEmit` | EXIT 0（修完 9 类错误后） |
| 空白/行尾 | `git diff --check` | EXIT 0，无输出 |
| i18n 完整性 | 缩进栈还原完整键路径后双向比对 | `pi` 块 zh=377 键 / en=377 键，**两侧各 0 独有**；5 个新组件引用 76 个 `pi.rules.*` / `pi.notifications.*` 键，两份文件**各 0 缺失** |
| i18n 占位符 | 扫 `pi` 块单花括号 + 80 个 `t(key, {...})` 实参比对 | 单花括号占位符 **0 处**；实参与 `{{...}}` 不符 **0 处**（脚本报过 1 处，核实为嵌套表达式误报） |

### 7.3 只读探针数字（实测，副本库）

| 探针 | 期望 | 实测 |
|---|---|---|
| `PRAGMA table_info(pi_notification)` 列数 | 上一版写 19 | **18**（8 业务列 + 10 ext；上一版把业务列错数成 9） |
| `PRAGMA index_list(pi_notification)` | 3 条 | **4** 条 = 3 条显式（`pi_notification_run` / `_unread` / `_list`）+ `sqlite_autoindex_pi_notification_1`（`id` 主键自带） |
| `pi_rule.last_status` 迁移后存在 | true | true（迁移前 false） |
| digest 当日段查询计划 | 走 `pi_task_owner` 双边界 | `SEARCH pi_task USING INDEX pi_task_owner (owner_user_id=? AND status=? AND due_at>? AND due_at<?)` + `USE TEMP B-TREE FOR ORDER BY`（窗口函数 `COUNT(*) OVER ()` 导致，行数 = 该账号未完成任务数） |
| `countOpenTasks` | 走覆盖索引 | `SEARCH pi_task USING COVERING INDEX pi_task_owner (owner_user_id=? AND status=?)` |
| 未读计数 / 全部已读 | 走 `pi_notification_unread` | 两者均 `SEARCH pi_notification USING COVERING INDEX pi_notification_unread (owner_user_id=? AND read_at=?)` |
| 通知列表（有游标） | 带 `(created_at,id)` 双边界 | `SEARCH pi_notification USING INDEX pi_notification_list (owner_user_id=? AND (created_at,id)<(?,?))` |
| 规则到期扫描 | 走 `pi_rule_due` 双边界 | `SEARCH pi_rule USING INDEX pi_rule_due (enabled=? AND next_run_at>? AND next_run_at<?)` |
| 本地 `due_at` 样本 5 行：字符串比较 vs `datetime()` | 一致 | 5 行全部一致（`len=19` 全部） |

**裁剪语句实跑（副本库，含数据）**：这两条 SQL 含窗口函数，`tsc` 查不出语法/语义问题，故在副本上真跑：

| 语句 | 造数 | 结果 |
|---|---|---|
| `pruneNotifications`（每账号 500） | 2 账号 × 620 条 = 1240 | 裁剪后每账号 **500**（500 / 500） |
| `pruneRuleRuns`（每规则 200 + 全局 2000） | 3 规则 × 300 条 = 900 | 裁剪后每规则 **200**（200 / 200 / 200），全局 600 |

**游标写法实测（方案外发现）**：`(a < ? OR (a = ? AND id < ?))` 展开式在 `EXPLAIN QUERY PLAN` 里**只吃到 `owner_user_id=?` / `rule_id=?` 单边界**；改写成行值比较 `(a, id) < (?, ?)` 后多拿到 `(created_at,id)<(?,?)` 与 `started_at<?`。等价性实测：同一游标下两种写法返回 20 行 id 序列完全一致；50 行同一 `created_at` 分两页取全，去重后 50 = 50（0 漏 0 重）。**已按行值写法落库**（`listRuleRunsPage` / `listNotifications`）。

### 7.4 本轮未跑（明确列出）

- `vitest` 单测、`astro build`、dev server：**均未跑**（项目约定测试只写不跑，等用户手动触发 `.microfeed-gate-subset`）。
- 浏览器端到端（铃铛 60 秒轮询、历史弹窗「加载更多」、未读角标 `9+`）：未跑。
- 远程 D1 迁移 0211 未应用（`yarn manage` 会打生产库，须用户明确执行）。

---

## §8 完成记录

- **实际改动文件**：32 个（21 改 + 11 新），清单见 §5。
- **证据 1 —— 行数（`git diff --stat` 与 `wc -l`，2026-11-21）**：

```
 manage-cli/lib/snapshot.ts                  |   6 +-
 src/components/admin/AdminSidebar.tsx       |   7 +-
 src/components/admin/pi/PiRuleTab.tsx       | 489 ++++++++++++++++++++++++----
 src/pages/[adminPath]/ajax/pi/rules/runs.ts |   7 +-
 src/server/admin/user-owned-tables.ts       |   2 +
 src/server/maintenance.ts                   |  27 +-
 src/server/pi/handlers.ts                   | 149 +++++++--
 src/server/pi/scheduling.ts                 | 386 ++++++++++++++--------
 src/server/pi/store.ts                      | 344 +++++++++++++++++--
 src/server/pi/tools.ts                      |  14 +-
 src/server/pi/types.ts                      |   2 +
 src/server/webhooks/events.ts               |  23 +-
 src/shared/Pi.ts                            |  60 +++-
 src/shared/StringUtils.ts                   |  25 +-
 src/shared/i18n/en.ts                       |  61 +++-
 src/shared/i18n/zh-CN.ts                    |  61 +++-
 tests/unit/pi-scheduling.test.ts            | 358 +++++++++++++++++++-
 tests/unit/support/pi-sqlite-db.ts          |   5 +-
 wrangler.jsonc                              |   5 +-
 21 files changed, 1817 insertions(+), 283 deletions(-)
```

上表之外还有 2 个改动文件是代码评审轮补的（`git diff --stat` 合计已含在上面的 21 文件 / 1817 插入里）：`src/client/admin-date-format.ts`（+13，新增 `formatAdminDbDateTime`）、`src/server/pi/pending-actions.ts`（+1/−1，改指 `@/shared/PiSchedule`）。

新文件 11 个合计 **1038 行**（0211 迁移 55、`PiSchedule.ts` 165、`PiDueAt.ts` 114、`NotificationBell.tsx` 84、`NotificationCenter.tsx` 235、`PiRuleHistoryDialog.tsx` 143、`ruleScheduleForm.ts` 115、`ruleRunDisplay.ts` 22、3 个通知端点 43 + 34 + 28）。

- **证据 2 —— 静态门禁**：`npx tsc --noEmit` EXIT 0；`git diff --check` EXIT 0 无输出；i18n 审计：`pi` 块 zh **377** / en **377**、两侧各 **0 独有**、5 个新组件引用的 **76** 个键 **0 缺失**（明细见 §7.2）。
- **证据 3 —— 只读探针**：见 §7.3（表列数、索引数、5 条查询计划、5 行 `due_at` 一致性）。
- **结果**：D01–D20 全部有实现（其中 D13 的上限在代码评审轮才真正接线，见 §8.4 第 1 条）；另修 §8.3 的 7 条 + §8.4 的 11 条 + §8.5 的 5 条方案外问题；测试用例 32 → 57（净增 25 = 首轮 23 + 方案 A 追加 2）；`once` / `digest` / 成功通知 / 通知中心分页 / cron 粒度五条主链路代码完成。**单测与构建未跑，不算已验收**。
- **遗留**：
  1. 等用户触发 `.microfeed-gate-subset` 跑单测与构建（未跑前状态停在 🔨）。
  2. `pi_task.status` 的 `DEFAULT 'open'` 活陷阱（D17）本轮**只加注释不改表**：改默认值要重建表，与 0211 无关，单独立项。
  3. 远程 D1 迁移未应用。
  4. 第一期 markdown 前台验收仍缺富文本样本文（与本轮无关，另一条线）。

### 8.3 实施期发现并修正的方案外问题（7 条）

1. **新表要登记两个横切清单（方案漏写）**。`pi_notification` 带 `owner_user_id`，不登记会分别踩两处：
   - `src/server/admin/user-owned-tables.ts` 的 `USER_OWNED_TABLES` —— 删 1 个账号留 N 行孤儿通知；`tests/unit/user-delete-coverage.test.ts` 会从迁移 DDL 枚举带 `user_id` / `userId` / `owner_user_id` 列的表逐张核对，**不补就红**。
   - `manage-cli/lib/snapshot.ts` 的 `SNAPSHOT_TABLES.ephemeral` —— `assertClassifiedTables` 拒绝任何未登记的表，**不补快照直接失败**。归 ephemeral 而非 durable：通知每条指向 `run_id`，而 `pi_rule_run` 本身归 ephemeral，携带过去只会得到「点开找不到来源」的死链。
2. **keyset 游标改用行值比较**：`(a < ? OR (a = ? AND id < ?))` 只吃到单边界，`(a, id) < (?, ?)` 才是双边界（见 §7.3 末段，等价性已实测）。
3. **`ApiSchemas.ts` 不需要改**：上一版方案写错了，实测 `ajax/pi/*` 无一进 OpenAPI 规范。
4. **成功路径必须写通知（方案只写了失败通知，功能上是硬伤）**。Talorys `executeAutomation` 的 `reminder` / `task_digest` / `agent_prompt` 三个成功分支**都**会 `notifications.create(...)`（`talorys-agent.ts:161 / 179 / 192`）。只在失败时通知，等于：提醒到点不响、每日摘要看不到 —— 用户得打开规则历史才知道发生过什么。已补 `successNotificationStatement`，与 `finishRun` / `advanceRule` 同一个 `db.batch`（要么都成、要么都不成）。标题用 `rule.name`（一条账号下有多条规则，固定英文「Reminder」无法区分，且服务端没有 locale 上下文）；正文按新增常量 `PI_NOTIFICATION_BODY_MAX = 2000` 截断（通知中心一次列 50 条，照搬 8000 字符会让首屏拉 400 KB 文本）。
5. **digest 两段会重复计数**：`Due today` 起点从「今日 00:00」改成「now」，否则今天早些时候到期的任务同时出现在 Overdue 与 Due today，两段合计比实际多算一遍。Talorys 是在内存里 `.filter(t => !overdue.some(o => o.id === t.id))`，本实现直接在 SQL 边界切开。
6. **未读数必须由服务端给**：三个写端点（列表 / 标记已读 / 删除）都回 `unread = COUNT(*)`，前端不再用「已加载页里的未读条数」推角标 —— 否则未读 500 条、只拉 50 条时，标记一条已读角标会从 500 掉到 49。
7. **`disableRuleStatement` 不再硬编码 `last_status='failed'`**：一次性提醒过了 24 小时窗口是「正常终结」而非失败，写 `failed` 会污染 D07 去重状态 —— 用户重新启用后第一次真失败的通知会被吞掉。改为可选参数：传值才写该列。

### 8.4 代码评审轮（`/code-review` 双轴）发现并修正的 11 条

评审基准 = `HEAD`（`b0c6fa8`）→ 工作区，Standards 轴 + Spec 轴并行跑。下面每条都是**先核实成立**再改的，附修法。

1. **D13 的上限只定义、没接线（Spec 轴判「声称已改、代码未改」）**。`PI_RULE_DUE_LIMIT` / `PI_RULE_AGENT_PROMPT_PER_TICK` 定义在 `Pi.ts` 但全仓 **0 引用**；`scanDueRules` 的 `limit?` 从不传入，`dueRules` 仍是 `limit = 200`，`agent_prompt` 也没有单轮封顶 —— 而 ADR 修订记录已经写了「100 / ≤20」。修法：`dueRules` 默认值改 `PI_RULE_DUE_LIMIT`；`scanDueRules` 的 `limit` 参数去掉可选、默认 `PI_RULE_DUE_LIMIT`；循环内对 `kind === "agent_prompt"` 计数，超过 `PI_RULE_AGENT_PROMPT_PER_TICK` 直接 `continue`（游标不推，下一轮继续）。口径：cron 从 24 次/天变 1440 次/天后，单轮 D1 子请求必须从 200×4–5 ≈ 1000 降到 100×4–5 ≈ 500，否则撞 Workers 单次调用 1000 子请求上限。
2. **通知的写端点用了读权限码**。`notifications/read.ts`（POST 标记已读）与 `[id].ts`（DELETE）用的是 `CONTENT_PI_RULES_READ`，而 `ajax/pi/` 下所有其它模块的写/删都是 `:MANAGE`（`rules/[id].ts:36/57`、`tasks/[id]/complete.ts`、`notes/[id].ts:37/61` 等 12 处）。只读角色因此能删自己的通知。修法：两个写端点改 `CONTENT_PI_RULES_MANAGE`；GET 列表多返 `canManage`（`hasPermission(locals, …)`），前端 `NotificationCenter` 三个写入口按它隐藏/禁用 —— 与项目「显隐由服务端算、授权在端点二次校验」的范式一致。
3. **`disableRuleStatement` 仍在写 `updated_at`**（D14 越界）。上游注释写着「`updated_at` 只由 create / update / toggle 写」，但函数体两个分支都 `SET … updated_at = ?`。后果：一次性提醒到点被自动关闭后，该规则会按 `updated_at DESC` 跳到规则列表首位。修法：两条 UPDATE 都去掉 `updated_at`。
4. **失败通知正文没走截断**。成功分支用 `clampNotificationBody(result)`，失败分支直接 `执行失败：${error}` 拼串 —— 一个带长栈的错误信息会把 2000 字上限捅穿（通知中心一次列 50 条，首屏体量按条数线性放大）。修法：失败分支同样过 `clampNotificationBody`。
5. **后台时间显示没走 `formatAdminDateTime`**（`docs/agents/admin-ui.md` 要求后台所有日期统一 `YYYY-MM-DD HH:MM:SS` 本地时区）。三处各自拼串或直出 UTC 原串：`PiRuleTab.formatLocal`、`PiRuleHistoryDialog` 的 `{run.startedAt}`、`NotificationCenter` 的 `{entry.createdAt}`。修法：`admin-date-format.ts` 新增 `formatAdminDbDateTime`（先把 DB 的 `YYYY-MM-DD HH:MM:SS` UTC 串补 `T`+`Z` 再交给 `formatAdminDateTime` —— 直接喂给 `new Date("2026-11-21 23:59:59")` 会按本地时区解释，东八区整体偏 8 小时），三处全部改调用它。
6. **死常量 / 死代码**：`PI_RULE_RUN_KEEP = 500`（已被「每规则 200 + 全局 2000」取代，0 引用）、`PI_SCHEDULE_WEEKDAYS`（0 引用）、`nowDueAtText`（0 引用）、`scheduling.ts` 末尾的 `export {computeNextRun, parseSchedule}` 转发壳（Middle Man）。修法：四处全删；`handlers.ts` / `pending-actions.ts` / 测试三处 import 改指 `@/shared/PiSchedule`。
7. **`pad2` 抄了 4 份**（`PiRuleTab` / `ruleScheduleForm` / `scheduling` / `PiDueAt`；另有 2 处本次未动）。修法：`src/shared/StringUtils.ts` 加 `pad2`，4 处改 import。
8. **`RUN_TONE` / `RUN_LABELS` 抄了 2 份**（`PiRuleTab` 与 `PiRuleHistoryDialog`）。修法：新建 `src/components/admin/pi/ruleRunDisplay.ts` 收口，两处 import。
9. **注释踩了禁用词**（AGENTS.md §8）：`1:1 对齐` ×2（`scheduling.ts`）、`落地`（同文件）、`而不是` ×2（`handlers.ts` 游标说明、`store.ts` 陈旧 running 说明）。修法：逐条改写成陈述句。
10. **`PiRuleHistoryDialog` 的空 catch**：分页失败只 `setHasMore(false)`，用户会以为这条规则只有一页。修法：补 `showToast(t("common.networkError"), "error")`。
11. **`readPiNotificationsHandler` 手工断言 body**：`(body ?? {}) as {id?: unknown; all?: unknown}` + 分支判断，与本文件其余 **10 处** `xxxSchema.safeParse(body)` 的范式不一致，且允许 `{}` / `{id:""}` 走到 handler 才报错。修法：`Pi.ts` 新增 `piNotificationReadSchema`（`z.union([{all:true}, {id}])`），handler 改 `safeParse` + `AppError(invalidInput, 400)`。

另有两项**判断后不改**，记录理由：

- **表单对不可解析 spec 的回落**（`formStateFromRule`）。彻底修法是给表单加 `rawSpec` + `scheduleDirty`，8 个 onChange 点全部要改；当前做法是**打开编辑弹窗时先 toast 告知**（新增键 `pi.rules.scheduleUnrepresentable`），用户知道保存会重写调度。原 spec 本身已非法（cron 会把它判 failed 并关规则），保存等于修好它。
- **`PiDigestTask.total` 每行携带总数**。`COUNT(*) OVER ()` 一次查询同时给「前 N 条」与「总数」，省一段 COUNT；代价是总数作为尾随列重复在每行上，读代码时容易误以为是「该任务的条数」。已由字段名 `total` 与注释约束，暂不拆。

### 8.5 通知类型与失败标记（方案 A 确认后追加的 5 项）

用户在「成功路径通知是否保留」一题上选了方案 A（保留成功通知 + 补类型区分）。这一轮把「铃铛里只有一串无法分辨的标题」补成可分类的通知列表。

1. **通知表用 `ext1` / `ext2` 存类型与结局**。`pi_notification` 18 列里没有 kind / status，前端拿到的 `PiNotification` 只有 `title` / `body` / `readAt` / `createdAt`，无法区分提醒、摘要、AI 结果，也无法判断哪条是失败。修法：`insertNotificationStatement` 写入 `ext1 = rule.kind`、`ext2 = 'ok' | 'failed'`；`rowToNotification` 读回并做容错回落（`ext1` 非法 → `reminder`，`ext2` 非法 → `ok`）。不新开业务列的理由：`ext1`–`ext10` 在 0211 已建且全 NULL，加列要再开一个迁移。
2. **失败文案从库里搬到前端**。原实现把「执行失败：」拼进 `body`（`scheduling.ts` 一行硬编码），英文界面用户会看到中文正文。修法：`body` 只存错误原文，`NotificationCenter` 按 `status === "failed"` 渲染红色「执行失败 / Failed」标签。副作用是库里不再有可 grep 的中文前缀，排查失败记录改用 `ext2 = 'failed'` 定位，比 grep 正文更准。
3. **通知列表加类型图标**。`KIND_GLYPH` 把 `reminder` / `digest` / `agent_prompt` 映到 `Bell` / `CalendarClock` / `Sparkles`，失败统一覆盖成 `AlertTriangle` + 红底；图标三种配色对应「失败 / 未读 / 已读」。标签复用 `pi.rules.kindReminder` / `kindDigest` / `kindAgentPrompt`（规则表单下拉用的同一套叫法），原先在 `pi.notifications` 块里另加了三个同义键，核实后删除 —— 同一概念两处维护会让「摘要」与「每日摘要」长期并存。
4. **高频间隔在表单里给量化提示**。`PI_NOTIFICATION_KEEP = 500` 的裁剪挂在 `isDailyMaintenanceDue`（每天 00:00 一次），间隔 1 分钟的规则当天就能堆到 1440 条未读。修法：`Pi.ts` 加 `PI_NOTIFICATION_HIGH_FREQUENCY_MINUTES = 30`；表单在 `repeat === "every"` 且间隔 < 30 时显示「每 {{minutes}} 分钟执行一次，每天约 {{daily}} 条通知」。只提示不拦保存 —— 高频轮询是合法用法。
5. **用例 55 → 57**（净增 2）：三种 kind 的 `ext1` 落库各 1 条断言、失败通知的 `ext2` 与「body 不含中文前缀」1 个用例；另在既有分页用例里补「无 ext1 / ext2 的行回落成 reminder + ok」2 条断言。

只读探针（本地实例库 `ctwh-881019-xyz`，`mode=ro`）：`pi_notification` **18 列**，`ext1` / `ext2` 均存在，当前 **0 行**（无历史数据要回填）。`npx tsc --noEmit` = **0**；i18n 新增 2 键（`pi.notifications.failedBadge`、`pi.rules.everyHighFrequencyHint`）zh / en 各 1 处。

### 8.6 摘要通知元素化（A2 + 原位展开）

用户反馈摘要通知正文「普通人看不懂」：`Overdue (2)` / `13（11-20 23:59 · high）` / 空段甩一个 `—`，是机器视角的裸 markdown。拍板走 A2（结构化存库 + 前端元素化渲染）+ 原位展开（点概要行就地展开分段卡片，不弹独立面板）。

**数据形状**：摘要规则的 `body` 从一坨 markdown 改存带 `pi.digest.v1` 标记的 JSON（`{format, opening, totalOpen, sections:[{type, count, tasks:[{title, dueAt, priority, daysOverdue}]}]}`）。措辞（章节标题 / 优先级 / 逾期天数 / 概要句）一律不进库，由前端按 i18n 渲染；库里只放稳定 token。`daysOverdue` 后端算好存整数（`max(1, ceil((now-dueAt)/86400))`）。**空章节不进 `sections`**——今天到期 0 条就整段不出现，不再甩 `—` 占位。老摘要通知没有 `format` 标记，`parseDigestNotification` 返回 null，前端回落旧 markdown 渲染（向后兼容，不丢历史、不迁移）。

**两层交互**：收起时只显示一行概要元素（`已逾期 2 · 今天到期 0 · 还有 5 件没完成`）；点概要行 `aria-expanded` 原位展开成**分段卡片**（Badge 章节标题 + 任务明细行：标题 / 到期时刻 / 逾期天数徽标 / 优先级徽标）。`count` 记全量、`tasks` 只留前 20，余量前端折「还有 N 条」。

**改动 7 处**：`src/shared/Pi.ts`（新增 `PiDigestNotification` / `PiDigestSection` / `PiDigestTask` 类型 + `parseDigestNotification` 守卫，坏 JSON 一律回落 null 不抛错）、`src/server/pi/scheduling.ts`（`buildDigest` 改产结构化对象，删 `formatDueInZone` / `digestLine` / `pad2` 死代码；digest 分支 `JSON.stringify({format, ...digest})`）、新增 `src/components/admin/pi/DigestNotificationBody.tsx`、`src/components/admin/pi/NotificationCenter.tsx`（按 `kind==="digest" && parseDigestNotification` 分流，否则旧 markdown）、`zh-CN.ts` / `en.ts`（`pi.notifications.digest.*` 9 键）、`tests/unit/pi-scheduling.test.ts`。

**验证**：`tsc --noEmit` = **0**；`yarn i18n:check` = **3326 / 3326 passed**；`vitest run tests/unit/pi-scheduling.test.ts` = **57 passed**（digest 三用例改断结构化 JSON；另修正 2 个**陈旧断言**——成功/失败路 `db.batch` 语句数在「通知进 batch」那一轮已从 2 变 3，断言仍写 2，与本次 digest 改动无关，一并修正）。**未跑**：全量门禁（`yarn typecheck` / `yarn test` / 构建）、真机 dev server 渲染目视——留给用户手动触发。

### 8.7 双轴代码评审（`/code-review`）与修复

对全部未提交改动（固定点 `HEAD`=`b0c6fa8`，34 文件 / 12 新文件）跑 Standards + Spec 双轴评审，修掉 5 条真问题、记录 6 条判断项。

**已修（5 条）**：

1. **摘要 JSON 被 2000 字硬截断（严重）**。Spec 轴实测：20 条常规标题 + 5 条今天到期 ≈ 2549 字符 > `PI_NOTIFICATION_BODY_MAX`(2000)，`successNotificationStatement` 的 `clampNotificationBody` 会把 JSON 拦腰截断成非法 JSON → `parseDigestNotification` 返回 null → 前端回落成半截 markdown（正是 §8.6 要消灭的形态）。修法：`buildDigest` 加**尺寸收口**——序列化超过上限时从最后一个章节（dueToday，较不紧急）向前逐条丢尾部任务、保留 `count`（「还有 N 条」语义不变），直到落进 2000；开场白封顶新增常量 `PI_DIGEST_OPENING_MAX = 200`。补回归用例：长标题 × 25 断言**通知 body**（非 run.result 的 8000 路径）≤2000 且 `parseDigestNotification` 可解析、count 保留 25、tasks 收缩。
2. **dueToday 段 `daysOverdue` 落假数据**。前一版对每行都算 `max(1, ceil(负数))`，今天到期的任务存成「逾期 1 天」。修法：`toSharedTask(task, isOverdue)`，dueToday 一律 0。补用例断言。
3. **`parseDigestNotification` 每 entry 调两次**。`NotificationCenter` 改为 map 回调里算一次 `const digest = …`，渲染复用。
4. **部署配置 cron 与方案不符**。根 `wrangler.jsonc` 改成了 `*/1`，但 `manage-cli/lib/config.ts:790` 渲染 per-instance 部署配置时**硬编码 `0 * * * *`（webhooks 开）/ `[]`（webhooks 关）**——生产实际按小时级（3599s）跑，webhooks 关的实例 Pi 永不执行，与「最坏 59s」的结论矛盾。修法：抽出 `piCron = "*/1 * * * *"`，webhooks 两分支都用它（Pi 随部署内置，cron 频率与 webhooks 开关解耦）；空扫约 1440 次/天走索引点查，占 D1 免费额度 0.03% 量级。同步改 `instance-management.test.ts` 3 处断言。**这是行为变更**：webhooks 关的部署现在也每分钟跑 cron（做每日清理 + Pi 扫描）。
5. **`pi_note_project` 未登记 `SNAPSHOT_TABLES`**（notes projects 特性迁移 0210 的漏项，独立于 digest）。`snapshot.test.ts` 报「refused unclassified application tables」。修法：`manage-cli/lib/snapshot.ts` durable 分类加 `pi_note_project`。

**记录但未改（判断项 / 既有 / 越界）**：`parseDigestNotification` 的 try/catch 回落 null（这是用户拍板的向后兼容设计，读路径坏一条不应让整个列表崩）；`notificationKindFromDb`/`notificationStatusFromDb` 的 ext1/ext2 容错（上一轮既有）；`NotificationBell` 轮询 `!res.ok` 静默（best-effort 轮询）；`PiDueAt` 的 `CANONICAL_PATTERN` 是严格格式快速路径（非死分支）；`formatPiTime` 与 16 处 `replace(" ","T")+"Z"` 重复（跨多模块重构，越界）；`"9+"`/`"3m 5s"` 硬编码（次要 UI 格式）；`export type {PiSchedule}` 零消费者（待确认后清理）。

**铃铛位置**：Spec 轴指出 plan §2 决策 5 写「侧栏品牌行右侧」，实现却在右上角（`AdminHeaderActions`）——这是**用户后续明确要求改到右上角（主题后、用户前）**，实现正确，此处补记该改址，plan 原文决策 5 已被用户覆盖。

**复验**：`tsc` = 0；`i18n:check` = 3326/3326；`pi-scheduling` = **59 passed**（+2 回归用例）；`manage-cli/snapshot` = **46 passed**；`manage-cli/instance-management` webhook 用例 = 2 passed。
