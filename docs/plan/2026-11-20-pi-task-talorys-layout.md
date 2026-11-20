# 功能：Pi 任务页按 talorys 重做布局与交互，并扩三态状态 / 四档优先级

- **状态**：规划中
- **日期**：2026-11-20

## 调查取证

| 项 | 现状 | 证据 |
| --- | --- | --- |
| 状态 | `open / done` 两态 | `src/shared/Pi.ts:142/290`；全仓仅 3 处引用 |
| 优先级 | 数字 `0-9` | `src/shared/Pi.ts:149/295/303`；写点 5 处、读点 3 处 |
| 表结构 | `status TEXT`、`priority INTEGER`，均无 CHECK | `migrations/0205_schema_pi_tasks_rules.sql:38-39` |
| 迁移序号 | 最新 `0208` | `migrations/` 目录 |
| ADR 序号 | 最新 `0083` | `docs/novel-cms/adr/` |
| 参考实现 | talorys `TasksPage`（316 行）+ `TaskPlanCard`（344 行） | `D:\git\AiCode\talorys\apps\web\src\` |
| 项目可复用组件 | `StatusTabs` / `Label` / `AdminSelect` / `AdminDialog` / `alert-dialog` / `Skeleton` / `Badge` / `EmptyState` | `src/components/ui/`、`src/components/admin/shared/` |

## 决策与落点

见 [ADR-0084](../novel-cms/adr/0084-pi-task-status-priority.md) D1-D7。摘要：

| 项 | 落点 | 决策 |
| --- | --- | --- |
| 状态模型 | `src/shared/Pi.ts` | `todo / in_progress / done`；API 不收 `open` |
| 优先级模型 | `src/shared/Pi.ts` | `low / medium / high / urgent`，DB 映射 `0/3/6/9` |
| 迁移 | `migrations/0209_schema_pi_task_status_priority.sql`（新） | 存量 `open`→`todo`，priority 归四档 |
| 存储层 | `src/server/pi/store.ts` | rowToTask 映射 / listTasks 三态 / createTask 默认 todo+low / updateTask 收 status 并联动 completed_at |
| 业务层 | `src/server/pi/handlers.ts` | 复核后无需改动：create/update 直接 `safeParse(piTask*Schema)`，自动吃新 schema；complete 幂等不变 |
| AI 工具 | `src/server/pi/tools.ts` | taskList 三态 + `open` 查询聚合；writeTask 收四档 |
| 前端 | `src/components/admin/pi/PiTaskTab.tsx` | 按 talorys 重写布局与交互，全用项目组件 |
| 文案 | `src/shared/i18n/{zh-CN,en}.ts` | 中英同步补键 |

## 影响面

- 动到的文件：`Pi.ts`、`store.ts`、`tools.ts`、`PiTaskTab.tsx`、两份 i18n、新 migration、新 ADR；相关测试 `pi-store.test.ts` / `pi-endpoints-d1.test.ts` 中 `open` 断言与 `priority: 3` 入参需同步。`handlers.ts` 仅复核无需改动（safeParse 自动适配新 schema）。
- 不动：权限码（复用 `content:pi-tasks:read/manage`）、页面入口 astro、`action-log.ts`（只记列名）、provider 的 priority（另一套字段，同名不同域）。
- D1 查询：`taskList` 继续走 `pi_task_owner (owner_user_id, status, due_at)` 左前缀 + `ORDER BY due_at, priority DESC`，映射只发生在结果集转换，SQL 语句与扫描行数不变。

## 上游隔离

- 新逻辑集中在 `src/shared/Pi.ts` 的映射常量、新 migration 与 `PiTaskTab.tsx`；上游文件只做行级改动。
- 架构决策：先写 `docs/novel-cms/adr/0084-pi-task-status-priority.md` 再引用。

## 验证

- 自验用只读探针：`npx tsc --noEmit`、中英键数 grep 对比、`git diff HEAD --check`、迁移文件 SQL 复核。
- 测试只写不跑；完整门禁由用户手动触发。
- [x] 补三态与四档映射的测试（只写）
- [x] 只读探针数字记录到完成记录

## 完成记录

- 实际改动：9 个已跟踪文件 + 3 个新文件。`handlers.ts` 经复核无需改动，故未计入；进程日志 `featureList.md` 加 1 行。
- 证据：
  - `git diff HEAD --stat`（code-review 修复后）：9 files changed, 570 insertions(+), 229 deletions(-)。其中 `PiTaskTab.tsx` 549、`store.ts` +58、`tools.ts` +48、`Pi.ts` +32、两份 i18n 各 +20、`pi-store.test.ts` +67、`pi-endpoints-d1.test.ts` +4、`featureList.md` +1。
  - 新文件：`migrations/0209_schema_pi_task_status_priority.sql`、`docs/novel-cms/adr/0084-pi-task-status-priority.md`、本 plan。
  - `npx tsc --noEmit` EXIT=0。
  - 中英 `pi.tasks` 键数各 40（40/40，无重复键）。
  - 内存库迁移探针：6 行样例 `open→todo`、priority `0/2/5/9→0/3/6/9`，`done/in_progress` 保持；重放一次结果相同（幂等）。
  - `git diff HEAD --check` clean。
- 结果：三态状态 + 四档优先级全链路打通；任务页布局与交互对齐 talorys，控件均为项目组件。
- code-review 修复（2026-11-20）：`PiTaskTab.tsx` 枚举改从 `PI_TASK_STATUSES`/`PI_TASK_PRIORITIES` 派生、日期变换收敛到 6 个 helper；`store.ts listTasks` 恢复 `open=未完成` 查询过滤（与 `taskList` 工具同口径，避免迁移后 `?status=open` 把 done 一并返回），并补回归测试。
- 遗留：完整门禁与浏览器实测由用户手动触发；本地 D1 实例尚未应用 0209 迁移。
