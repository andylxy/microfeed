# ADR-0084: Pi 任务改三态状态与四档优先级——对齐 talorys Tasks 的数据模型与交互

现状：Pi 任务页沿用 ADR-0077 的两态 / 数字模型，talorys `TasksPage` 用三态 / 四档枚举：

- `PiTaskStatus = "open" | "done"`（`src/shared/Pi.ts:142`），只有「完成」一个动作；talorys 有 `todo / in_progress / done` 三态。
- `PiTask.priority: number`（`src/shared/Pi.ts:149`），schema 收 `0-9` 整数（`Pi.ts:295/303`）；talorys 用 `low / medium / high / urgent` 四档。
- `pi_task.status TEXT DEFAULT 'open'`、`priority INTEGER DEFAULT 0`（`migrations/0205_schema_pi_tasks_rules.sql:38-39`），两列都无 CHECK 约束。
- 前端 `PiTaskTab.tsx`：新建要填 3 个输入框、删除直接点在列表行、编辑器用原生 `<label>` + 数字 Input。

只读调查证据（2026-11-20）：

- `PiTaskStatus` / `PI_TASK_STATUSES` 全仓仅 3 处（`src/shared/Pi.ts:142/148/290`），扩展不牵连其它模块。
- priority 写点 `store.ts:704/712/730/735`、`tools.ts:566/574`；读点 `store.ts:647`、`tools.ts:382/594`；审计字段表 `action-log.ts:47` 只记列名，不受影响。
- `completeTask`（`store.ts:744`）用 `WHERE completed_at IS NULL` 保证幂等；`writeTaskComplete`（`tools.ts:588`）同口径。
- talorys 参考：`apps/web/src/pages/TasksPage.tsx` 与 `apps/web/src/components/TaskPlanCard.tsx`。

- 状态：Accepted（2026-11-20 用户拍板「连后端一起改」+「四档下拉」）
- 关联：ADR-0077（Pi 数据载体）、ADR-0080（物理删）、ADR-0083（相邻对话页交互，互不冲突）
- 依据：`src/shared/Pi.ts:142-155,288-306`、`src/server/pi/store.ts:640-765`、`src/server/pi/handlers.ts:438-520`、`src/server/pi/tools.ts:368-415,549-620`、`migrations/0205_schema_pi_tasks_rules.sql:33-59`

## 决策

### D1 状态扩为三态
`PiTaskStatus = "todo" | "in_progress" | "done"`，`PI_TASK_STATUSES` 同步。API 不再接受 `open` 作为任务状态；存量行由迁移转成 `todo`。

### D2 优先级改四档枚举，DB 仍存数字
`PiTaskPriority = "low" | "medium" | "high" | "urgent"`，映射为 `0 / 3 / 6 / 9`。`src/shared/Pi.ts` 导出 `PI_TASK_PRIORITIES`、`PI_TASK_PRIORITY_VALUE`、`piTaskPriorityFromDb`；schema 收枚举字符串，`PiTask.priority` 为枚举；`store.ts` 写入前映射成数字、读出时映射回枚举，`tools.ts` 的 `taskList` 输出同样映射。

理由：`pi_task.priority` 是 INTEGER 列，`taskList` 用 `ORDER BY priority DESC`（`tools.ts:384`）。SQLite 不支持改列类型，改 TEXT 要重建表和索引；映射常量保留原有排序语义，迁移量从「重建表」降为「一条 UPDATE」。

### D3 迁移 0209
`migrations/0209_schema_pi_task_status_priority.sql`：

- `UPDATE pi_task SET status = 'todo' WHERE status = 'open'`
- `UPDATE pi_task SET priority = CASE WHEN priority >= 7 THEN 9 WHEN priority >= 4 THEN 6 WHEN priority >= 1 THEN 3 ELSE 0 END`

映射区间：原 `0` → `low(0)`、`1-3` → `medium(3)`、`4-6` → `high(6)`、`7-9` → `urgent(9)`。status 列无 CHECK 约束，无需改表结构；priority 列保持 INTEGER。回滚只能把 `todo/in_progress` 改回 `open`，priority 归一后无法还原原值，在迁移注释里写明。

### D4 写路径
- `createTask` 默认 `todo` / `low`（原 `open` / `0`）；
- `updateTask` 增 `status` 字段并联动 `completed_at`：切到 `done` 写当前时间，切离 `done` 清空；priority 同样收枚举；
- `completeTask` 保留幂等语义（`completed_at IS NULL`），供 complete 端点与 AI 工具复用；
- `writeTask` 的 priority 参数改四档枚举字符串，`writeTaskComplete` 行为不变。

### D5 读路径与查询
- `rowToTask` 把未知 status 收敛到 `todo`（与 `rowToRule` 对未知 kind 的处理同形），priority 走 `piTaskPriorityFromDb`；
- `listTasks` 的 status 过滤接受三态；
- `taskList` AI 工具的 `status` 参数增 `todo/in_progress/done`，保留 `open` 作查询过滤值表示「所有未完成」（默认），它不作为任务状态写入。

### D6 前端布局与交互
`PiTaskTab` 重写：PageHeader 补 description，保留项目 `StatusTabs`；quick add 单输入框（today 自动填当日截止）；任务行加日历图标 + 过期红字 + 项目/描述，优先级徽标仅高/紧急且未完成显示；删除移入编辑器并加 `AlertDialog` 确认；表单全用项目 `Label` / `AdminSelect` / `Input` / `Textarea`；加载态用 `Skeleton`，错误用 `showToast`。不引入 talorys 专有组件。

### D7 i18n
中英同步补 `description / overdue / deleteTitle / deleteMessage / statusTodo / statusInProgress / statusDone / priorityLow / priorityMedium / priorityHigh / priorityUrgent` 等键；改既有 `pi.tasks.*` 时两边同步。
