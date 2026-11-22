# 功能：Pi 规则执行器 Phase 2——模板建任务、确定性判据 DSL、真自动标 done

- **状态**：✅ 已完成（2026-11-22，commit `98a5b43`）
- **日期**：2026-11-22
- **关联 ADR**：[ADR-0090](../novel-cms/adr/0090-pi-executor-deterministic-criteria.md)（本轮新增）
- **前序**：[Phase 1 plan](./2026-11-22-pi-rule-executor-task-closure.md) · [ADR-0089](../novel-cms/adr/0089-pi-rule-executor-task-closure.md)（已实现，commit `421078f`）
- **迁移号**：0214（接 0213）

## 背景：Phase 2 要补什么

Phase 1 已把执行器管道打通，但有四处诚实的缺口：

1. **判据只有 `manual`**——`PiCompletionCriteria`（`src/shared/Pi.ts:267`）是单值类型 `{type:"manual"}`，`evaluate` 逻辑根本不存在，执行器干完活**只能**提议、只能等人确认。用户要的 (b)「明确可机检的条件」一点没落地。
2. **规则只能认领一条已存在任务**——`pi_rule.ext1` 只有 `{taskId}` 形态；「每周一自动建本周周报任务」这类需求做不了。
3. **`autoCompletable` 是死字段**——`store.createTask` 签名收了它（`src/server/pi/store.ts:935`），但生产代码**零调用点**传入；`writeTaskTool` 的 INSERT 只写 7 列、不碰 `ext1`/`ext2`。等于开关装了没接线。
4. **任务页没有 `autoCompletable` 编辑入口**——人建的任务永远 `false`，只能靠测试代码设。

Phase 2 就补这四处。

## 用户拍板的既定边界（来自 Phase 1 plan / ADR-0089）

| 决策点 | 用户选择 | 本阶段如何落实 |
|---|---|---|
| 自动完成判据 | (b) 明确可机检的条件 | 三种确定性纯函数判据（D1），无 AI 自评 |
| 自动完成开关 | 只对打了 `auto_completable` 的任务生效 | 判据成立 **且** `autoCompletable=true` 才自动标 done（D4） |
| 范围 | 连「规则自动创建任务」也要 | 模板建任务 + 幂等去重（D2/D3） |
| 交付形式 | 正式设计文档，先审后做 | 本文档 + ADR-0090 |

**继承 Phase 1 的概念边界**：`agent_prompt` 是未知域，保持无工具只读出文本，本阶段**不碰**。执行器只管已知任务域。

## 落点

- **层级**：`src/shared/`（判据 union + 评估纯函数 + 模板类型 + zod schema）+ `src/server/pi/`（建任务、判据判定、自动闭环、store）+ `migrations/0214`（唯一索引 + 语义登记）+ `src/components/admin/pi/`（规则表单模板模式、判据选择器、任务页开关）
- **分层约束**（AGENTS.md §3）：
  - 评估器落 `src/shared/PiCompletionCriteria.ts`——server 判定与前端预览要同一份逻辑，落 server 会导致 client 复刻一遍（违背 SSOT）；它只依赖 `src/shared/DateTime.ts` 的 `toInstant`/`toDayKey`，不 import server，满足 shared 中立性。
  - 建任务与自动闭环落 `src/server/pi/`（依赖 D1 与审计镜像，只能 server）。
  - **是否新增模块**：否。新增 1 个 shared 纯函数文件 + 扩既有 `src/server/pi/` 三文件，不建顶层目录。

## 查重与扩展点

| 需要的能力 | 既有实现（禁造轮子） | 本阶段怎么用 |
|---|---|---|
| 建任务 | `store.createTask`（`store.ts:935`）已支持 `sourceRuleId` / `autoCompletable` | 直接调，补 `ext3` 幂等键参数 |
| 标 done + 审计 | `pending-actions.ts:523` `confirmTaskComplete` 的 batch 形状 | 抽出同构的 `completeTaskByRule`，只换 `source` |
| 任务状态查询 | `store.getTask`（`store.ts`） | G1-a 闸门与判据评估都复用它 |
| 时间比较 / 日期键 | `DateTime.ts` 的 `toInstant` / `toDayKey` | 判据与幂等键唯一入口 |
| 迁移 | `migrations/` 顺序编号 | 0214 |
| 权限码 | 沿用 `pi-rules:manage` / `pi-tasks:manage` | **不新增** |
| 页面 | 规则页 / 任务页已存在 | **不加新页面**，故不触发 `AdminPageGuards.ts` 登记 |

## 影响面

- **`src/shared/Pi.ts`**：`PiCompletionCriteria` 扩为三态联合；新增 `PiTaskTemplate` / `PiExecutorTarget`；`piRuleCreateSchema`/`piRuleUpdateSchema` 的 `completionCriteria` 换新 schema，executor 字段加 `template`；`piTaskUpdateSchema` 加 `autoCompletable`；`PiTask` 加 `idempotencyKey: string | null`（`ext3`）。
- **`src/shared/PiCompletionCriteria.ts`**（新建）：`evaluateCompletionCriteria` + `computeIdempotencyKey` + `renderTemplateTitle`，全纯函数。
- **`src/server/pi/store.ts`**：`createTask` 加 `idempotencyKey` 写 `ext3`；`rowToTask` 读 `ext3`；新增 `findTaskByIdempotencyKey`；`updateTask` 支持 `autoCompletable`（写 `ext2`）；`parseCompletionCriteria` 支持三态 + 兼容老数据。
- **`src/server/pi/executor-task.ts`**（新建）：`ensureTemplateTask`（幂等建/复用）、`completeTaskByRule`（audit `source='rule'`）。
- **`src/server/pi/scheduling.ts`**：executor 分支改为「取目标（claim/template）→ G1-a → 预判 → 跑 agent → 后判 → 自动 done / propose」；`fireRule` 的 `linkedTaskId` 参数语义换成解析后的目标。
- **`src/server/pi/providers.ts`**：`PiExecutorRunner` 签名从 `(rule, owner, linkedTaskId)` 改为 `(rule, owner, taskId)`（调用方已解析出真实 taskId），系统提示词补「完成后按判据由系统判定，勿自行宣布完成」，并按判据类型给 `completionCriteriaHint`。
- **`src/server/pi/tools.ts`**：执行器白名单加 `writeTaskUpdate`（改 `title`/`description`/`dueAt`/`priority`，不给 `status`）——否则 agent 无法把 `- [ ]` 勾成 `- [x]`，`checklistComplete` 的后判通道不可达。
- **`src/server/pi/pending-actions.ts`**：评估后**无需改动**（`proposeTaskComplete` 的既有说明已够用，`criteriaSatisfied` 最终没加），保持原样。
- **`src/components/admin/pi/ruleScheduleForm.ts` + `PiRuleTab.tsx`**：executor 分区加「目标来源」二选一（认领已有任务 / 按模板建任务）；模板字段表；判据下拉（manual / duePassed / checklistComplete）。
- **`src/components/admin/pi/PiTaskTab.tsx`**：任务行加 `autoCompletable` 开关 + 来源规则标识已有（Phase 1 做过）。
- **`src/shared/i18n/zh-CN.ts` / `en.ts`**：模板字段、判据三态、开关、自动完成提示等新键，双语对齐。
- **`migrations/0214_*.sql`**：`pi_task.ext3` 语义登记 + 唯一索引（**全量**，不带 WHERE——实测带 WHERE 的部分索引会让点查退化成全表扫描，见 ADR-0090 D2）；**无宽表加列**。
- **D1 查询**：`findTaskByIdempotencyKey` 走 `(owner_user_id, ext3)` 唯一索引点查（EQP 应为 `SEARCH pi_task USING INDEX pi_task_idempotency`），需实测记录。
- **API 规范**：`piTaskUpdateSchema` / 规则 schema 变更走 `src/shared/Pi.ts`（不是 `ApiSchemas.ts`，Pi 模块自持），OpenAPI 生成产物不涉及。

## 上游隔离

- 全部改动在 `ext_*` 列 + Pi 专属文件；上游 origin=andylxy/microfeed 无 Pi 模块，无冲突面。
- 架构决策先写 ADR-0090 再引用（迁移 0214 注释会写 `ADR-0090`，`check-adr.ts` 会校验）。

## 工单拆解（tracer bullet，按依赖序）

| 票 | 标题 | 依赖 |
|---|---|---|
| 01 | shared 层：判据三态 + 模板类型 + 评估纯函数 + zod schema | — |
| 02 | 迁移 0214：`ext3` 语义登记 + 唯一索引（全量） | 01 |
| 03 | store：`ext3` 幂等键读写 + `updateTask` 支持 `autoCompletable` | 02 |
| 04 | 执行器任务模块：`ensureTemplateTask` 幂等建任务 + `completeTaskByRule` 审计 `rule` | 03 |
| 05 | `fireRule` 双通道判据 + 模板分支 + runner 签名调整 | 04 |
| 06 | 前端：规则表单模板模式 + 判据选择器；任务页开关 | 05 |
| 07 | i18n 双语 + 测试（只写不跑）+ 完成记录回填 | 06 |

## 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`。
- 自验用只读探针（`EXPLAIN QUERY PLAN`、行数），数字写进注释或本 plan。
- [x] 写出对应测试（不运行）：判据三态纯函数边界（due 为空/未到/已到、无复选框/部分勾/全勾）、幂等键同期只建一条、双通道预判跳 agent、自动 done 审计 `source='rule'`、模板继承 `autoCompletable`（`tests/unit/pi-executor-phase2.test.ts`）
- [x] 只读探针数字已记录（0214 索引 EQP、重复键拒绝、多条 NULL 与空串的唯一性行为——见完成记录）
- [x] ADR-0090 已写并随批提交

## 完成记录（做完后补，必须绑真实证据）

- 实际改动文件（25 个，与「影响面」对账）：
  - **共享契约**：`src/shared/Pi.ts`（判据三态联合 / `PiTaskTemplate` / `PiExecutorTarget` / `PiTask.idempotencyKey` / `PI_ACTION_SOURCES` 加 `rule` / create+update schema 扩模板与互斥 / `piTaskUpdateSchema` 加 `autoCompletable`）
  - **共享纯函数（新建）**：`src/shared/PiCompletionCriteria.ts`（`evaluateCompletionCriteria` / `computePeriodKey` / `computeIdempotencyKey` / `computeTemplateDueAt` / `renderTemplateTitle`）
  - **共享常量（补漏）**：`src/shared/PiSchedule.ts`（补 `PI_TIMEZONE` 导出——commit `421078f` 的 `src/server/pi/tools.ts` 已在 import 它，但该文件当时漏提交）
  - **迁移（新建）**：`migrations/0214_schema_pi_executor_idempotency.sql`（ext3 语义登记 + 全量唯一索引）
  - **服务端**：`store.ts`（ext3 读写、三态判据解析、双形态目标、`updateTask` 写 ext2、`findTaskByIdempotencyKey`）、`executor-task.ts`（新建：`ensureTemplateTask` / `completeTaskByRule`）、`scheduling.ts`（目标解析并入 G1-a 闸门 + 双通道判据）、`providers.ts`（runner 签名改 taskId + 按判据给提示 + 系统提示词移除已不在白名单的 writeTaskComplete）、`tools.ts`（执行器白名单加 `writeTaskUpdate`）、`handlers.ts`（模板与认领互斥校验）、`src/pages/[adminPath]/ajax/pi/rules/[id]/run.ts`（run 端点注入 `executorRunner`，修「立即执行执行器规则必抛 runner not wired」）
  - **前端**：`ruleScheduleForm.ts`（targetMode / 模板七字段 / 判据类型）、`PiRuleTab.tsx`（目标来源二选一 + 模板字段表 + 判据下拉）、`PiTaskTab.tsx`（autoCompletable 开关与徽标）、`PiAuditTab.tsx`（`rule` 来源标签）
  - **i18n**：`zh-CN.ts` / `en.ts` 各 29 键（grep 校验 1:1）
  - **测试**：`pi-executor-phase2.test.ts`（新建，**只写不跑**）、`pi-scheduling.test.ts`（fixture 补 `taskTemplate`）、`support/pi-sqlite-db.ts`（`MIGRATIONS` 加 0214）
  - **文档**：ADR-0090（新建）、本 plan（新建）、ADR-0089（实施期修正：白名单去 `writeTaskComplete`、Phase 2 加 `writeTaskUpdate`）、Phase 1 plan 加「Phase 2 实现修正」括注 + commit hash、`featureList.md` 加行
- 证据：
  - `git diff --cached --stat -- . ':(exclude)docs/plan'`：**22 文件 `1572 insertions(+), 137 deletions(-)`**（2026-11-22 暂存区实测；排除 `docs/plan/` 是为避开「改本 plan 文本会改变全量数字」的自指，代码 + 测试 + 迁移 + ADR 均在统计范围内；含 4 个文档共 25 文件）
  - `npx tsc --noEmit`：**`0 error TS`**（2026-11-22 两次实测：实现完成后、code-review 修复后各一次，含新增测试文件）
  - **只读探针（`EXPLAIN QUERY PLAN`，node:sqlite 内存库，2026-11-22）**：
    - 部分唯一索引（`WHERE ext3 IS NOT NULL AND ext3 <> ''`）→ `WHERE owner_user_id = ? AND ext3 = ?` 走 **`SCAN pi_task`（全表扫描）**
    - 全量唯一索引 → **`SEARCH pi_task USING INDEX pi_task_idempotency (owner_user_id=? AND ext3=?)`**
    - 重复幂等键 → `UNIQUE constraint failed: pi_task.owner_user_id, pi_task.ext3`（fast-fail，不 upsert）
      - 2 条 NULL `ext3` → 均插入成功；2 条空串 → 唯一约束冲突（据此决定人手建任务写 NULL）
  - **代码评审核对（双轴 code-review，2026-11-22）**：抓出 3 处硬问题并已修——① `checklistComplete` 后判通道不可达（白名单无改任务内容的工具）→ 新增 `writeTaskUpdate`；② `completeTaskByRule` 同秒重放会重复写审计/用量 → 加早退 + guard 追加 `NOT EXISTS` 审计判据；③ `ensureTemplateTask` 在 `startRun` 前抛错会冒泡打断 `scanDueRules` 整轮 → 用 `executorResolveError` 接住后走统一 failed 路径。
  - commit hash：`98a5b43`（分支 `feature/pi-ai-module`，25 文件 `1695 insertions(+), 138 deletions(-)`，含 ADR-0090 / 本 plan / 迁移 0214 / 测试）
- 结果：三条确定性判据（`manual` / `duePassed` / `checklistComplete`）+ 模板幂等建任务 + 预判/后判双通道自动闭环 + 任务级开关全部落地；`manual` 判据在 `autoCompletable=true` 之上仍强制 HITL，开关无法绕过人确认。
- 遗留：门禁 `.microfeed-gate-subset` 由用户手动触发；「同项目下任务全部完成」判据未做（ADR-0090 D1 明确不在本期）；模板仅支持 `{{date}}` 一个占位符；`src/shared/DateTime.ts` 至今未提交（见下方「已知仓库缺口」）。

### 真机联调补记（2026-11-22 第二轮，Playwright MCP + 本地 D1）

- 环境：`http://127.0.0.1:4321/admin`（实例 `ctwh-881019-xyz`），账号 `probe-admin@local.test`，Chromium 无头 1440x900。
- 七条链路全部实测通过：

| 链路 | 触发 | 结果 |
|---|---|---|
| 模板建任务 + `duePassed` 预判 | 规则 `E2E Phase2 模板建任务`（`8Rm8LF-Nwf6`）点「立即执行」 | `判据已成立（duePassed:reached），跳过 agent 并自动标完成。` |
| 认领 + `checklistComplete` 预判 | 规则 `E2E 认领清单任务`（`XxkR-Wk3nut`） | `判据已成立（checklist:all-done(2))…` |
| 认领 + 后判（agent 改清单） | 规则 `E2E 清单后判任务`（`3rAlGtvw6Ud`） | agent `writeTaskUpdate` 勾选两项后 `判据成立（checklist:all-done(2)），已自动标完成。` |
| HITL 提议 → 人确认（409 分支） | 待确认页点第二条「确认」 | toast 由英文变为 `规则在提议后被修改，请重新确认。` |
| 待确认页「取消」 | 点第一条「取消」 | 卡片 2→1 条；库里 `bApqymJaWsx` 的 `status='cancelled'`、`result='cancelled'`、`resolved_at='2026-11-22 14:16:13'` |
| 任务页手动「完成」 | 新建 `E2E 手动完成验证` 后点行尾「完成」，浮层再点「完成」 | 今天 2→1、已完成 5→6；任务 `Y6tTpth2dBV` 变 `done` |
| 审计页「回滚」 | 回滚 `pi_task/Zu_SxLT8Lpf` 的 `ruleAutoComplete`（审计 `Z-3HybB-Xrj`） | 新审计 `KZOKlYLVMnx`（`source='user'`、`flag='rollback'`）；任务回 `todo`、`completed_at` 清空，`ext1/ext2/ext3` 完整保留 |

- 库内证据（只读探针，`file:…?mode=ro`）：
  - 模板任务 `Zu_SxLT8Lpf`：`ext1='8Rm8LF-Nwf6'`、`ext2='1'`、`ext3='8Rm8LF-Nwf6:2026-11-22'`、`due_at='2026-11-22 00:00:00'`；同 `ext3` 计数 1（幂等生效）。
  - `ruleAutoComplete` 审计 3 条（`13:51:24` / `13:55:26` / `14:00:36`），`source='rule'`，`after_json` 为整行含 ext 列（回滚可等值比较）。
  - 人手建任务 `XxkR-Wk3nut` / `P7lIwNDRuf2` 的 `ext3` 为 `NULL`，两条并存（唯一索引不约束 NULL）。
- 本轮新修（4 项，均来自真机联调暴露）：
  1. `taskList` 工具 SQL 漏 `description` 列 → agent 拿不到清单内容，`checklistComplete` 后判通道实际不可用；补列 + 1200 字截断。
  2. 目标上已有未决 `proposeTaskComplete` 时重跑 agent 会二次提议撞 409、整轮 run 记 `failed` → 新增 `hasPendingTaskComplete` + G1-b 闸门改走 skip。
  3. 自动闭环后同任务的未决提议仍停在 `pending`，人再点确认撞版本冲突 → `completeTaskByRule` 的 `db.batch` 追加取消语句（以本批审计行存在为条件）。
  4. 中文后台错误 toast 显示英文：`AppError` 构造期就按默认语言翻好 `message`，而 38 个 Pi ajax 路由的 `serviceError(error)` 没传 request → `localizedServiceError` 只能拿 `message` 兜底。共享助手补可选 `request`，Pi 全部路由改为 `serviceError(error, request)`（60 处调用点；仓库内其他 7 个 ajax 模块共 70 余处仍单参，属并行范围，见下方缺口）。
- commit hash：`8c5d97a`（分支 `feature/pi-ai-module`，54 文件 `213 insertions(+), 150 deletions(-)`）。
- 未跑门禁：`yarn test` / `.microfeed-gate-subset` 仍由用户手动触发；`npx tsc --noEmit` 本轮实测 `0 error TS`（1 次，60 处调用点批量改动后）。
- 观察（非缺陷）：任务页手动完成**不写** `pi_action_log`，`source='user'` 目前只覆盖待确认页确认与审计回滚 —— 与既有审计设计一致（只记 agent 写入、规则自动闭环、人工确认、回滚），本轮未改动。
- E2E 数据按用户要求保留：规则 3 条、任务 5 条（`Zu_SxLT8Lpf` / `XxkR-Wk3nut` / `3rAlGtvw6Ud` / `P7lIwNDRuf2` / `Y6tTpth2dBV`）、提议 2 条（`YyDUbFc_ZQV` pending、`bApqymJaWsx` cancelled）。

### 实施期修正（2026-11-22 第三轮）：撤掉执行器的 HITL 提议

用户裁定：**「HITL 提议不需要，这是后端执行计划，不是对话」**——任务本身就是人预先确认过的意图载体，再叠一层完成确认只是把自动化变回人工队列。三个拍板点：`manual` 判据在执行器**禁用** / 库内历史 pending 提议**保留**待人手动处理 / G1-b 闸门**删除**。

- 代码改动：
  - `src/shared/Pi.ts`：新增 `piExecutorCompletionCriteriaSchema`（只收 `duePassed` / `checklistComplete`），执行器 create/update 字段改用它 → 传 `manual` 在 schema 层 400。
  - `src/server/pi/tools.ts`：`executorToolset` 去掉 `taskCompleteProposalTool`，白名单 5→4（`timeNow` / `taskList` / `writeTask` / `writeTaskUpdate`）；`writeTaskUpdate` 描述与 `proposeTaskComplete` 注释改口径。
  - `src/server/pi/providers.ts`：`EXECUTOR_SYSTEM_PROMPT` 去掉「用 `proposeTaskComplete` 提议」，改为「判据不成立就如实结束」；`completionCriteriaHint` 三支同步。
  - `src/server/pi/scheduling.ts`：删 G1-b 闸门与 `hasPendingTaskComplete` 调用；判据不成立时文案改「本轮未标完成，等下一轮」；**顺手修一处文案矛盾**——判据成立但任务没开自动完成时，原先把两者混成「判据未成立（checklist:all-done(2)）」，现在拆成两句。
  - `src/server/pi/pending-actions.ts`：删 `hasPendingTaskComplete`（19 行）；`proposeTaskComplete` / `confirmTaskComplete` 保留给对话。
  - `src/server/pi/store.ts`：执行器判据缺省 `manual` → `duePassed`。
  - `src/components/admin/pi/PiRuleTab.tsx` + `ruleScheduleForm.ts`：判据下拉只留两项、默认 `duePassed`、切到执行器时把 `manual` 归一到 `duePassed`。
  - 测试 `tests/unit/pi-rule-executor.test.ts`：「runner 提议完成 → 落待确认」改成「判据不成立 → 不标完成、不产生提议」；`autoCompletable` 那组改成 fireRule 视角。`npx tsc --noEmit` 0 error。
- 真机验证（Playwright，实例 `ctwh-881019-xyz`）：
  - 规则表单切「执行器」→ 判据下拉只有「过了截止时间即完成 / 清单全部勾选即完成」，默认 `duePassed`。
  - `POST /admin/ajax/pi/rules` 带 `completionCriteria:{type:"manual"}` → **400** `Pi 助手输入不合法…`。
  - 新建任务 `23IW9ehdSik`（清单含一项外部依赖）+ 规则 `wR1SA9ZssTU`（`checklistComplete`，认领该任务）→ 立即执行：run `ok`，结尾 `判据已成立（checklist:all-done(2)），但任务未开自动完成，本轮未标完成；开启「允许自动完成」后才会闭环。`；`pi_pending_action` 仍 2 条（1 待处理），**未新增提议**。
  - 打开该任务「允许自动完成」再执行：`判据已成立（checklist:all-done(2)），跳过 agent 并自动标完成。`，任务 `done`、`ext2='1'`，审计 `ruleAutoComplete` / `source='rule'`。
- **本轮发现的新风险（未处理，待决策）**：第一轮执行时 agent 明确写了「等第三方回函…外部依赖，暂时拿不到」，**仍把该项从 `[ ]` 改成 `[x]`**。撤掉 HITL 后，`checklistComplete` + `autoCompletable=true` 的实际闭环依据就是 agent 自己勾的框，等价于 ADR-0090 D1 明令不做的「AI 自评」。三个可选方向：执行器的 `writeTaskUpdate` 不给 `description`（清单只能人勾，规则到点收口）/ 执行器判据只留 `duePassed` / 维持现状并在表单加提示。
- 数据保留：新增 `pi_task.23IW9ehdSik` 与 `pi_rule.wR1SA9ZssTU` 均已 `done` 闭环，按约定留在库里。

## 已知仓库缺口（本轮发现，不在本 plan 范围）

`src/shared/DateTime.ts` 在工作树里是**未跟踪**文件（`?? src/shared/DateTime.ts`），但 commit `421078f` 已提交的 `src/components/admin/pi/piFormat.ts`、`src/components/admin/pi/PiRuleHistoryDialog.tsx` 等文件在 import 它 —— 即 `421078f` 单独 checkout 出来编译不过。该文件属并行的「时间格式统一」任务（`docs/novel-cms/adr/0088-unified-time-format.md`、`docs/plan/2026-11-22-time-format-unification.md`、`migrations/0212_*` 均未提交），故本轮**未**擅自带入，只登记在此。补齐时机 = 时间格式统一任务提交时一并落库。

**ajax 错误文案的语言缺口（仓库级，本轮只修 Pi）**：`src/pages/[adminPath]/ajax/` 下 9 个模块共 130 余处 `serviceError(error)` 单参调用，`audit` / `book-chapter` / `book-info` / `fang-yao` / `ming-ci` / `review` / `yao-alia` / `zhongyao` 仍有 70 余处未传 request，这些模块的错误 toast 在中文后台同样显示英文。共享助手已支持可选 `request`，迁移只需逐点补参，无签名破坏；本轮按「只改任务范围」只覆盖 Pi 的 60 处。
