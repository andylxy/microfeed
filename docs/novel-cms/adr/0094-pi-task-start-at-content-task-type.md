# ADR-0094: Pi 任务系统优化——开始日期 + 任务内容下沉 + 任务分类

ADR-0084 建任务表时只有 `due_at`（截止日期），没有 `start_at`（开始日期），任务的时间维度不完整。ADR-0089/0091/0093 把执行器收口成「到点跑 → 跑完 → 目标任务标完成」，但执行器的提示词一直放在规则层面（`pi_rule.message`），批次模式下所有任务共用同一个提示词——这与「每个任务要求不同」的现实不符。任务本身也没有分类（AI Agent 任务 vs 普通任务），执行器对两类任务一视同仁，无法区分「该跑 agent 的任务」和「给人做的任务」。

本决策补齐这三个缺口：**任务加开始日期（`start_at`）+ 任务内容改名为「任务内容」并下沉为执行器提示词 + 任务分类（`task_type`）区分 AI Agent 任务与普通任务。** 用户拍板的核心诉求（2026-11-23 对话）：「`/admin/pi/tasks/` 当前只有截止日期,没有开始日期」「建立任务.只能标题和备注,没有任务内容输入框」「提示词（发给 AI 的指令）不合适..这里应该是填写执行器的背景」「要把提示词（发给 AI 的指令）移入任务管理.因为每个任务要求都不同」「任务继续把分类细化,AI的Agent提示,还是普通任务.执行器根据分类进行规划任务执行」。

- 状态：Accepted（2026-11-23 用户逐点拍板并确认方案）
- 关联：ADR-0084（任务表建表）、ADR-0089（执行器 Phase 1）、ADR-0090（执行器目标：claim/template）、ADR-0091（跑完一轮即完成）、ADR-0093（批次模式）
- 依据：用户 2026-11-23 对话——「1 `/admin/pi/tasks/` 当前只有截止日期,没有开始日期」「2 建立任务.只能标题和备注,没有任务内容输入框.」「3 自动化-执行器-新规则,-提示词（发给 AI 的指令） 提示词不合适..这里应该是填写执行器的背景.比如它是为解决什么问题的.设置的参数,额外说明是为什么这样设定的.」「4 要把提示词（发给 AI 的指令）移入任务管理.因为每个任务要求都不同,提示词也需要改变.」「5 任务继续把分类细化,AI的Agent提示,还是普通任务.执行器根据分类进行规划任务执行.」

## 决策

### D1 任务加开始日期（`start_at`）

任务表加 `start_at TEXT` 列，语义是「计划开始时间」（不是实际开始时间）。前端任务编辑表单加「开始日期」输入框，与「截止日期」并排。开始日期和截止日期都是必填。

- **新建任务**：补 `start_at` 为当天 00:00:00，补在**前端**任务页 `createTask`（`PiTaskTab.tsx:188-211`，与 `localTodayEndDb()` 补 `dueAt` 同一处），不补在后端 `store.createTask`（该函数 `dueAt: input.dueAt ?? null`，只透传不补值）。用户可在编辑框手动改。
- **历史任务迁移**：迁移 0217 补 `date(due_at) || ' 00:00:00'`（取 `due_at` 的 UTC 日期部分拼零点）。`due_at` 为空的历史任务补 `date(created_at) || ' 00:00:00'`；两者都空补 `date('now') || ' 00:00:00'`。**口径统一为 UTC 日界**：`date()` 取的是 UTC 日期，与 `T19` 存储域一致；前端分组比较也必须用 UTC（见 D1 核准 R1）。
  - **演进注记（2026-11-23，前端展示层口径改本地日界）**：上线当日用户复核提出「今天 = 今天 00:00:00–23:59:59，开始时间明天或之后 = 预期执行任务，今天之前 = 逾期」，这是**本地自然日**直觉（UTC+8 下本地 00:00–08:00 用 UTC 日界会让用户看到「还没到今天」却已归今天/逾期，反直觉）。故**前端分组展示层改用本地日界**（`PiTaskTab.tsx` 的 `sectionOf` / 排序，`formatDue().slice(0,10)` 取本地日与本地今天比），**存储写入与迁移补值仍保持 UTC**（写入一致性不变，R8 的 UTC 强制针对存储/写入端混乱，展示比较层不在此列）。这是对本文 D1「前端分组必须用 UTC」一句的**有意偏离**，仅限展示层；执行器判到期仍只看 `due_at`（本节末条不变）。
- **分组逻辑改（是语义切换，非纯改名）**：「预期执行任务」= `start_at > 今天`（还没到开始日期），「今天」= `start_at <= 今天`（已到开始日期，包括逾期）。原「即将进行」（`zh-CN.ts` 的 `filterUpcoming`）装的是 `due_at` 在未来的任务，新口径改用 `start_at` 判定，判定列从 `due_at` 切到 `start_at`，i18n 文案从「即将进行」改为「预期执行任务」。
- **不影响执行器判到期**：执行器仍只看 `due_at` 判到期（ADR-0093 D1），`start_at` 只影响前端分组，不参与执行器查询。
- **两字段必填的落点**：`start_at` / `due_at` 必填做成**前端表单校验 + Zod schema 双重**——`piTaskCreateSchema` / `piTaskUpdateSchema`（`Pi.ts:633-648`）当前 `dueAt` 是 `.optional()`、且无 `startAt` 字段；本决策加 `startAt: piDueAtSchema`（非 optional，但 `piDueAtSchema` 空串转 null，见核准 R6），`dueAt` 改非 optional。后端 3 个建任务入口绕过 schema，须各自显式补默认值（核准 R3）。

### D2 `description` 改名「任务内容」

不加新字段，把现有的 `description`（备注）改名为「任务内容」。语义从「备注」变成「任务的具体内容/要求」。

- **表单改**：任务编辑表单的 `description` Textarea 标签从「备注」改为「任务内容」，行数从 3 行放大到 8 行。
- **i18n 改**：`fieldNotes`「备注」→「任务内容」，placeholder 同步改。
- **表结构不变**：`pi_task.description` 列不改名，只改前端标签与 i18n 文案。

### D3 执行器提示词从规则下沉到任务

执行器的提示词不再放在规则层面（`pi_rule.message`），改为读任务层面（`pi_task.description`，即 D2 改名后的「任务内容」）。

- **规则的 `message` 字段改语义（仅执行器规则）**：执行器规则的 `message` 只作记录说明（给人看的），**不发给 AI**。标签从「提示词（发给 AI 的指令）」改为「执行器背景」，placeholder 改为「这个执行器是为了解决什么问题？有什么参数或额外说明？」。**存量不清空**：`reminder` / `digest` 两种规则仍读 `rule.message`（`scheduling.ts:190` 通知正文、`:414` 摘要开场白），它是共享列，不能像 0215 退役 ext 列那样整列清空（核准 R4）。
- **执行器 runner 改拼装**：读任务的 `description` 作为指令，不再读规则的 `message`。拼装格式改为：
  ```
  规则：${rule.name}
  目标任务 id：${taskId}（先用 taskList 找到它、读清当前状态，再决定怎么干）。
  任务内容：${task.description}
  ```
  `task.description` 为空时**不拼这一行**（沿用旧 `rule.message` 的空过滤，`providers.ts:495`），但空指令的任务在批次层要被挡掉（核准 R1）。
- **执行器 runner 签名改**：`PiExecutorRunner` 从 `(rule, ownerUserId, taskId: string)` 改为 `(rule, ownerUserId, task: PiTask)`。**6 处必须同步改**，漏 1 处会把对象拼进字符串变成 `[object Object]`：类型定义 1（`scheduling.ts:79`）、调用 2（`scheduling.ts:385` claim 路径 / `:402` template 路径）、实现 1（`providers.ts:469`）、注入 2（`src/server/maintenance.ts:128`、`src/pages/[adminPath]/ajax/pi/rules/[id]/run.ts:26`）。
- **模板建任务**：`PiTaskTemplate.description` 已存在（ADR-0090 D3），模板的 `description` 写入任务的 `description`（`executor-task.ts:53`），已满足「每个任务有自己的提示词」。`description` 是 optional，模板不填就建出空指令任务——批次层需挡（核准 R4）。

### D4 任务分类（`task_type`）

任务表加 `task_type TEXT NOT NULL DEFAULT 'normal'` 列，区分「AI Agent 任务」与「普通任务」。两个值：

- `ai_agent`：AI Agent 任务，执行器跑 agent 处理。
- `normal`：普通任务，给人做的，执行器跳过。

- **执行器批次模式捞任务时**：只捞 `task_type = 'ai_agent'`（`listDueTasksForExecutor` 查询加 `AND task_type = 'ai_agent' AND description <> ''`）。后一个条件是防「空指令任务被执行器烧额度」（核准 R1）。
- **claim/template 单目标模式**：不变，仍按 `linkedTaskId`/`taskTemplate` 认领或建任务（建模板任务时显式写 `task_type = 'ai_agent'`）。**claim 模式加 task_type 守卫**：`linkedTaskId` 指向 `normal` 任务时按「类型不匹配」跳过并记 run 失败（核准 R5）——否则与 D4「普通任务执行器跳过」直接冲突。
- **前端表单加「任务类型」下拉**：两个选项「AI Agent 任务」/「普通任务」，默认「普通任务」。
- **历史任务迁移**：默认 `normal`（用户拍板）。**上线即需把要交给执行器的存量任务批量改为 `ai_agent`**，否则批次模式可见的历史任务数为 0，规则到点全部空跑（核准 R2）。
- **索引**：现有 `pi_task_owner (owner_user_id, status, due_at)` 不含 `task_type`，加条件后索引只覆盖前 3 列、`task_type` 是残留过滤；不新建索引（存量 `ai_agent` 基数低，加索引收益为 0，见核准 R2）。
- **无 DB CHECK**：`pi_task` 的 `task_type` 不加 CHECK 约束（对齐 `status` 无 CHECK 的先例）；`rowToTask` 遇未知值回落 `normal`（核准 R3）。

## 后果

**正面**

- 任务时间维度完整：有计划开始时间 + 计划截止时间，前端分组更直观（「预期执行任务」= 还没到开始日期，「今天」= 已到开始日期）。
- 执行器提示词跟任务走：每个任务有自己的任务内容（`description`），执行器读它作为指令，满足「每个任务要求不同」的现实。
- 任务分类清晰：AI Agent 任务与普通任务分开，执行器只处理 AI Agent 任务，普通任务是给人做的。
- 规则的 `message` 字段语义修正：从「提示词」改为「执行器背景」，更符合实际用途（记录为什么设这个执行器、参数、额外说明）。

**负面 / 待办**

- 迁移 0217 要加两列（`start_at` + `task_type`）+ 历史数据迁移，迁移脚本稍复杂。
- 执行器 runner 签名改（从 `taskId` 改为 `task`），`fireRule` 要先读任务对象再传给 runner，多一次读库。
- 前端任务表单加两个字段（开始日期 + 任务类型），表单稍复杂。
- 历史任务迁移后全部默认 `normal`，如果用户希望某些历史任务被执行器处理，需要手动改成 `ai_agent`。

## 数据完整性核准（2026-11-23 双轴审查，逐条量化）

以下 9 条是方案定稿前对「数据不完整 / 数据异常」的逐方向核准。每条给：触发条件、量化数字、代码证据、处置。全部为只读查证，未跑测试（门禁用户手动触发）。

### R1 空指令任务被执行器捞到并标完成

- **触发**：`task_type='ai_agent'` 且 `description=''` 且 `due_at<=now`。`description` 在 `piTaskCreateSchema`（`Pi.ts:635`）是 optional，模板 `PiTaskTemplate.description`（`Pi.ts:665`）也是 optional，`ensureTemplateTask`（`executor-task.ts:53`）原样写空串。
- **量化**：批次单轮最多 5 条（`PI_EXECUTOR_BATCH_MAX=5`），每条烧 1 次完整 agent 循环（最多 12 次 `models.complete`，`PI_MAX_TURNS=12`）；旧规则路径对空 `message` 有一行过滤（`providers.ts:495`），新 `description` 路径没有 → 5 条空指令任务/轮 × 12 次调用/条 = 最多 60 次无效 AI 调用/轮。
- **证据**：`store.ts:977-979`（查询只按 status+due_at）、`Pi.ts:635/665`、`providers.ts:495`。
- **处置**：`listDueTasksForExecutor` 加 `AND description <> ''`；runner 拼装保留 `description` 空过滤。

### R2 历史任务全 normal 导致批次上线空跑

- **触发**：迁移 0217 把存量全设 `normal`（用户拍板），批次只捞 `ai_agent`。
- **量化**：历史任务中 `ai_agent` 基数 = 0 条；批次查询返回 0 行；每条 executor 规则到点只推游标、0 次 agent 调用，直到用户手动改存量任务类型。
- **证据**：`store.ts:975-980`、`Pi.ts:444`。
- **处置**：ADR 明写上线前置动作（批量改存量任务 `task_type`）；不新建索引（`ai_agent` 存量 0 条，索引收益 0）。索引覆盖实测口径：`EXPLAIN QUERY PLAN SELECT ... WHERE owner_user_id=? AND status IN (...) AND due_at<=? AND task_type='ai_agent'` → `SEARCH ... USING INDEX pi_task_owner`，`task_type` 为 residual filter。

### R3 三个建任务入口绕过 schema，NOT NULL 无 DEFAULT 会直接报错

- **触发**：`start_at` 设 `NOT NULL` 且无 DEFAULT 时，绕过 Zod schema 的 INSERT 不写该列 → SQLite 抛 NOT NULL 约束错。
- **量化**：建任务入口 3 个——`handlers.ts:559`（经 `piTaskCreateSchema`）、`executor-task.ts:51`（模板建任务，绕过）、`tools.ts:673`（AI `writeTask` 工具，绕过）。后 2 个 INSERT 必须显式写 `start_at` / `task_type`，否则报错（fast-fail 在 cron/AI 路径 = 规则标 failed）。
- **证据**：`store.ts:992-1024`（`createTask` 的 INSERT 列清单 12 列，无 `start_at`/`task_type`）、`executor-task.ts:51`、`tools.ts:673`。
- **处置**：`createTask` 的 INSERT 加 `start_at` / `task_type` 两列 + 参数；`input` 类型加两个可选字段，`start_at` 缺省由 store 补 `nowIso()` 当天 00:00、`task_type` 缺省 `'normal'`；`tools.ts:673` 的独立 INSERT 同步加两列。

### R4 规则 message 存量不能清空（与 0215 相反）

- **触发**：若照 0215 退役 ext 列的先例清空 `pi_rule.message`，`reminder` / `digest` 规则的正文与开场白一起消失。
- **量化**：`message` 仍是 4 种规则类型共享列，`reminder` 正文（`scheduling.ts:190`）、`digest` 开场白（`scheduling.ts:414`）2 处仍读它；上限 2000 字符（`Pi.ts:682`）；0215 清空的是 2 列（`pi_rule.ext2`、`pi_task.ext2`），且那 2 列代码读写路径已全删——`message` 不符合清空条件。
- **证据**：`scheduling.ts:190/414`、`Pi.ts:682`、`migrations/0215:34-35`。
- **处置**：`message` 列保留、存量不动；只在执行器规则的 UI 标签与 runner 读取上改语义。

### R5 claim 单目标路径无 task_type 守卫

- **触发**：`linkedTaskId` 指向一条 `normal` 任务，`fireRule` claim 路径 `getTask` 后照跑 agent + 标完成。
- **量化**：claim 路径 1 条（`scheduling.ts:385`），`getTask`（`store.ts:947-956`）不校验 `task_type`；与 D4「普通任务执行器跳过」冲突，产生 1 类数据异常（人建的普通任务被机器标 done）。
- **证据**：`scheduling.ts:385`、`store.ts:947-956`、`Pi.ts:674`。
- **处置**：claim 路径取到 task 后先判 `task_type`，非 `ai_agent` 记 run failed 并跳过（不标完成）。

### R6 start_at 必填与 NULL 分组错乱

- **触发**：`piDueAtSchema`（`Pi.ts:623-631`）把空串转 `null`，即便 `startAt` 设非 optional，传 `""` 仍落 NULL；前端 `formatDue(NULL)` 返回原串，`start_at <= 今天` 对 NULL 恒 false → 分组判定失效。
- **量化**：前端分组分支 2 个（today / upcoming），NULL 值使 `startAt` 分支恒 false；3 个建任务入口中 2 个绕过 schema（同 R3）。
- **证据**：`Pi.ts:623-631/637/646`、`PiTaskTab.tsx:106-109/261-266`。
- **处置**：`piDueAtSchema` 用于 `startAt` 时加 `.refine(v => v !== null)` 拒绝空串；`rowToTask` 对 `start_at IS NULL` 的历史行回落 `dueAt`（迁移已补值，这是双保险）；前端分组 NULL 时按 `dueAt` 走旧逻辑。

### R7 start_at > due_at 脏数据

- **触发**：用户把开始日期填得晚于截止日期；两个字段独立转换（`fromDateTimeLocal`，`PiTaskTab.tsx:102-104`），schema 无交叉校验。
- **量化**：0 处交叉校验（当前 `piTaskCreateSchema` / `piTaskUpdateSchema` 无 `.refine`）；后果：任务归「预期执行」（start_at 未来）但执行器按 `due_at` 捞取（已过期）→ 开始前被执行，时间维度自相矛盾。
- **证据**：`PiTaskTab.tsx:102-104`、`Pi.ts:633-648`。
- **处置**：在 `piTaskCreateSchema` / `piTaskUpdateSchema` 加 `.refine`：`startAt` 与 `dueAt` 都非空时 `startAt <= dueAt`，否则拒绝（400）。

### R8 日界错位：迁移补 UTC 日 00:00 vs 前端补本地日 00:00

- **触发**：前端 `localTodayEndDb`（`PiTaskTab.tsx:90-94`）用 `new Date(y,m,d,23,59,59).toISOString()` = 本地日 23:59 转 UTC；迁移 `date('now')` 取 UTC 日。UTC+8 下每日 00:00–08:00（8 小时/天）两者日期差 1 天。
- **量化**：以 2026-11-23 07:00+08（UTC 11-22 23:00）为例——迁移补 `date('now')||'00:00:00'` = `2026-11-22 00:00:00`；前端若补本地当天 00:00 = `2026-11-22 16:00:00` UTC，相差 16 小时、本地日历差 1 天；影响窗口 8h/天（本地 00:00–08:00）。
- **证据**：`PiTaskTab.tsx:90-94`、`DateTime.ts:49-57`、ADR-0088 D1（`pi_task` 属 T19/UTC 域）。
- **处置**：新建任务的 `start_at` 也按 UTC 补（用 `nowIso()` 截取日期拼 `00:00:00`），不用本地 `new Date(y,m,d,0,0,0)`；前端分组比较统一 `toInstant(start_at)` 转毫秒后与当天 UTC 日界比，不混本地日期。

### R9 runner 签名改动的 6 处同步

- **触发**：`PiExecutorRunner` 第三参从 `taskId: string` 改 `task: PiTask`，漏改任一处编译期或运行期出错（对象拼进模板字符串变 `[object Object]`）。
- **量化**：6 处——类型定义 1（`scheduling.ts:79`）、调用 2（`scheduling.ts:385/402`）、实现 1（`providers.ts:469`）、注入 2（`src/server/maintenance.ts:128`、`src/pages/[adminPath]/ajax/pi/rules/[id]/run.ts:26`）。
- **证据**：全仓 `grep -rn "PiExecutorRunner\|createExecutorRunner"` 命中 7 行（含 import），调用点 2 行。
- **处置**：6 处一次改完，typecheck 全量校验（用户手动触发门禁）。

### 核准结论

9 条风险全部有量化处置，**无遗留模糊项**。其中 R3（3 入口绕过 schema）、R5（claim 无守卫）、R6（NULL 分组）、R8（日界错位）4 条是「不改会产生真实坏数据」的硬约束，必须进实现；R1/R2/R7 是「不改会烧额度或自相矛盾」的行为约束；R4/R9 是「不改会丢数据或编译错」的同步约束。
