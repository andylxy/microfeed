# 2026-11-23 Pi 任务优化：开始日期 + 任务内容下沉 + 任务分类（ADR-0094）

- 设计：`docs/novel-cms/adr/0094-pi-task-start-at-content-task-type.md`（Accepted）
- 规格与工单：`.scratch/0094-pi-task-optimization/spec.md`、`issues/01`~`06`（均已完成）
- 触发：用户 5 点诉求（开始日期 / 任务内容输入框 / 执行器背景 / 提示词下沉到任务 / 任务分类）

## 交付内容

1. **迁移 0217**：`pi_task` 加 `start_at`（T19/UTC）与 `task_type`（TEXT NOT NULL DEFAULT 'normal'）；历史任务按 `date(due_at) || ' 00:00:00'` 回填（UTC 日界），全标 normal。
2. **任务数据模型**：`PiTask` 加 `startAt`/`taskType`；`rowToTask` 读新列，未知 task_type 回落 normal；`createTask`/`updateTask` 写新列；`todayUtcStart()` 收口到 `DateTime.ts` 供 store/tools/前端三处共用。
3. **schema 校验**：`piTaskCreateSchema`/`piTaskUpdateSchema` 加 `startAt`（必填、空串拒绝）、`taskType`（两值枚举），`dueAt` 改必填，加 `start_at <= due_at` 交叉校验。
4. **三条建任务入口**：表单 handler（走 schema）、规则模板（显式 ai_agent）、AI writeTask 工具（显式补 start_at/task_type）都写新列。
5. **任务页 UI**：编辑表单加开始日期、任务类型下拉，「备注」改「任务内容」+ Textarea 3→8 行；分组判定列 due_at→start_at，「即将进行」改名「预期执行任务」；任务行显示开始日期 + ai_agent 徽章。
6. **执行器提示词下沉**：runner 入参 taskId→task（6 处同步），拼装读任务 description；rule.message 只作执行器背景说明（UI 改标签），批次查询加 `task_type='ai_agent' AND description<>''`，claim 加类型守卫。
7. **i18n**：新增 12 键中英齐全（任务内容/开始时间/任务类型/预期执行任务/执行器背景等）。

## 数据完整性核准（9 条，全部有量化处置）

见 ADR-0094「数据完整性核准」章节。分三档：硬约束 4 条（R3 三入口绕过 schema / R5 claim 无守卫 / R6 NULL 分组 / R8 日界错位）、行为约束 3 条（R1 空指令烧额度 / R2 历史空跑 / R7 start>due）、同步约束 2 条（R4 message 共享列 / R9 runner 六处同步）。

## 完成记录（可复核证据）

- **迁移 0217 内存库探针**（node:sqlite）：4 条样例回填正确——有 due 取 `2026-11-22 00:00:00`、无 due 取 created 日、都空取当天、带时区串 `2026-11-23T00:30:00+08:00` 按 UTC 取 `2026-11-22`；重放 UPDATE 后值不变；`date()` 三种格式解析验证通过。
- **本地真库迁移**：`wrangler d1 migrations apply FEED_DB --local --persist-to <实例> --config <实例配置>` 执行 0217，6 commands 成功；只读探针确认 16 条任务 `start_at` 无 NULL、全部 `normal`、minStart `2026-11-20 00:00:00` / maxStart `2026-11-22 00:00:00`。迁移前后 D1 备份与清理按 local-env.md 完成，业务库目录只剩 1 个业务库 + metadata。
- **单测**：受影响 7 文件全绿——pi-rule-executor 14/14、pi-schema/pi-store/pi-executor-phase2/datetime-unification/pi-i18n-keys 合计 112/112、pi-handlers 26/26；合计 152 条通过。新增测试覆盖：startAt 必填/空串/start>due 拒绝/taskType 枚举（pi-schema 2 组）、批次只捞 ai_agent+非空 description、claim 绑普通任务 failed 跳过、未知 task_type 回落 normal（pi-rule-executor 3 条）。
- **门禁（用户手动触发 + 实现期常规校验）**：typecheck 0 errors（9 hints 既有无关）、adr:check 94/94、i18n:check en/zh-CN 3362/3362。
- **Playwright MCP 真机**（本地实例，测试账号 probe-admin@local.test）：
  - 任务页渲染：页签「今天2 / 预期执行任务1 / 已完成10」（建验证任务后）；编辑弹窗 8 标签齐（任务内容/任务类型/开始时间/截止时间等），Textarea rows=8，开始值 `2026-11-22T08:00`（UTC 零点转本地 +8）。
  - start>due 校验：填 2026-11-25 > due 2026-11-22 点保存 → toast「开始时间不能晚于截止时间」、弹窗保持打开未保存。
  - 分组：API 建 `startAt=2026-12-25` 任务 → 「预期执行任务」计数 0→1，页签内显示开始 `2026-12-25 08:00` / 截止 `2026-12-27 07:59`。
  - 规则页：执行器类型显示「执行器背景（只给自己看，不发给 AI）」+ 对应 placeholder；agent_prompt 类型仍显示「提示词（发给 AI 的指令）」。
  - 执行器端到端：建 ai_agent 任务（description「读清这条任务，把没做的拆成新任务」）+ 执行器规则（message「这是执行器背景说明，不应发给AI」）→ 立即执行 status=ok，任务标 done（completedAt 写入）；run.result 中 AI 明确引用任务 description、不引用规则 message（证明提示词下沉生效）；claim 绑普通任务 → run failed、任务保持 todo（证明 R5 守卫生效）。
  - 5 条验证数据（3 任务 + 2 规则）已通过 API 删除，用户原有数据未动。
- **异常循环修复记录**：
  1. 首次 Playwright 导航登录页 HTTP 500（`node_modules/.vite/deps_ssr/i18next.js` 不存在）——诊断 metadata 登记 599 条但 i18next/astro_compiler 未登记，判定优化器被 safe-delete 闸中断；按 local-env.md 三步恢复：停 dev server 进程链（PID 20240/25004，按命令行精确停）→ 移走 `.vite*` 到 `.vite-broken-*` → 带 `CODEBUDDY_SAFE_DELETE_ENABLED=0` 重启；重验 login 200、tasks 302、缓存文件重建，异常消除。
  2. pi-rule-executor 12 失败：`table pi_task has no column named start_at`——测试替身 `emptyPiDatabase` 的 DDL 只抽 CREATE TABLE、不含 ALTER，按既有 0208/0211 惯例补 0217 两列；重跑 14/14。
  3. pi-schema 2 失败：用例未传必填 startAt/dueAt——补合法时间基线，并新增必填/交叉校验/枚举两组测试；pi-handlers 1 处 seedDoneTask 同样补必填时间；pi-executor-phase2 1 处 claim 任务补 ai_agent；重跑 152/152。
  4. typecheck 2 errors：`nowIso` 重复 import（tools.ts 已从 store re-export）——去掉重复 import；0 errors。

## 已知限制

- 全量 vitest 在 Git Bash / 本会话跑 worker 池会 SIGTERM（缺 RESEND_API_KEY secret + 盘符 bug），属环境限制非代码问题；按影响面逐文件跑完 7 个相关测试文件。
- 当前 dev server 由 agent 后台任务启动（task gPUqfI），任务生命周期结束可能被回收；用户如需继续 UI 操作请在自己终端跑 `dev-local.bat`。
