# 功能：Pi 规则执行器 Phase 2——模板建任务、确定性判据 DSL、真自动标 done

> **⚠️ 本文档主体已被推翻（2026-11-22 第六轮）**：第五轮交付的「四态判据 DSL + `autoCompletable` 安全闸 + 预判/后判双通道」经用户复盘认定为过度设计，整体拆除，收口规则简化为一条「本轮跑成功即标完成」。现状以 [ADR-0091](../novel-cms/adr/0091-pi-executor-run-once-complete.md) 与下方「实施期修正（第六轮）」为准；ADR-0090 已标 `Superseded`。本文档保留作为设计历史，前五轮的判据 / 开关 / 双通道描述**不再反映当前实现**。

- **状态**：✅ 已完成（2026-11-22，commit `98a5b43`）；**第六轮已按 ADR-0091 重做（2026-11-22）**
- **日期**：2026-11-22
- **关联 ADR**：[ADR-0090](../novel-cms/adr/0090-pi-executor-deterministic-criteria.md)（本轮新增，**已被 ADR-0091 撤销**）· [ADR-0091](../novel-cms/adr/0091-pi-executor-run-once-complete.md)（第六轮新增，**当前实现**）
- **前序**：[Phase 1 plan](./2026-11-22-pi-rule-executor-task-closure.md) · [ADR-0089](../novel-cms/adr/0089-pi-rule-executor-task-closure.md)（已实现，commit `421078f`）
- **迁移号**：0214（接 0213）· 0215（第六轮，接 0214）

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
- **`src/server/pi/tools.ts`**：执行器白名单加 `writeTaskUpdate`（改 `title`/`description`/`dueAt`/`priority`，不给 `status`）——否则 agent 无法把 `- [ ]` 勾成 `- [x]`，`checklistComplete` 的后判通道不可达。（**此设计已被后续实施期修正推翻**：可写面收窄到 `title`/`priority`，见「实施期修正（2026-11-22 第四轮）」——让 agent 勾清单等于让它自证完成。）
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
- 结果：三条确定性判据（`manual` / `duePassed` / `checklistComplete`）+ 模板幂等建任务 + 预判/后判双通道自动闭环 + 任务级开关全部落地。（原文此处记「`manual` 判据在 `autoCompletable=true` 之上仍强制 HITL」——该通路已被 2026-11-22 第三轮修正撤掉：执行器 schema 不再接受 `manual`，也不产生任何待确认提议。）
- 遗留：门禁 `.microfeed-gate-subset` 由用户手动触发；「同项目下任务全部完成」判据未做（ADR-0090 D1 明确不在本期）；模板仅支持 `{{date}}` 一个占位符；`src/shared/DateTime.ts` 至今未提交（见下方「已知仓库缺口」）。

### 真机联调补记（2026-11-22 第二轮，Playwright MCP + 本地 D1）

- 环境：`http://127.0.0.1:4321/admin`（实例 `ctwh-881019-xyz`），账号 `probe-admin@local.test`，Chromium 无头 1440x900。
- 七条链路全部实测通过：

| 链路 | 触发 | 结果 |
|---|---|---|
| 模板建任务 + `duePassed` 预判 | 规则 `E2E Phase2 模板建任务`（`8Rm8LF-Nwf6`）点「立即执行」 | `判据已成立（duePassed:reached），跳过 agent 并自动标完成。` |
| 认领 + `checklistComplete` 预判 | 规则 `E2E 认领清单任务`（`XxkR-Wk3nut`） | `判据已成立（checklist:all-done(2))…` |
| 认领 + 后判（agent 改清单） | 规则 `E2E 清单后判任务`（`3rAlGtvw6Ud`） | agent `writeTaskUpdate` 勾选两项后 `判据成立（checklist:all-done(2)），已自动标完成。`（**该行为已按第四轮修正禁掉**：agent 现在改不了清单） |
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

### 实施期修正（2026-11-22 第四轮）：禁 agent 改清单，判据输入归人

第三轮登记的风险在用户拍板后处理：**「禁 agent 改清单」**（三选项里的推荐项）。理由：`checklistComplete` + `autoCompletable=true` 的实际闭环依据不许是 agent 自己勾的框——那正是 ADR-0090 D1 明令不做的「AI 自评」，而撤掉 HITL 后已无人复核这一笔。

- 代码改动：
  - `src/server/pi/tools.ts`：`writeTaskUpdate` 的**可写面从 `id/title/description/dueAt/priority` 收窄到 `id/title/priority`**；SQL 只写 `title` / `priority`；工具描述与注释改口径（清单与截止归人，执行器只收口）。`executorToolset` 注释同步。
  - **顺带修一处名单缺口**：上一轮把 `writeTaskUpdate` 加进了 `PI_TOOL_NAMES`（22 条），但 `installPiTools` 只装 21 个 → `tests/unit/pi-tools-registry.test.ts` 的「装齐 `PI_TOOL_NAMES`」断言必然红。改为 `PI_TOOL_NAMES` 回归 21 条（对话全量集），新增 `PI_EXECUTOR_TOOL_NAMES`（4 条）作为执行器白名单真源。21 = 14 只读 + 5 自动写 + 2 提议。
  - `src/server/pi/providers.ts`：`EXECUTOR_SYSTEM_PROMPT` 去掉「这一轮必须动用 writeTaskUpdate 改任务内容」的强制要求（现在它只能改标题/优先级，强逼只会造无效写），改为「把剩下的活拆成新任务 / 修订标题优先级；清单由人勾，不要替人勾」；`completionCriteriaHint` 的 `checklistComplete` 支去掉「请用 writeTaskUpdate 把 `[ ]` 改成 `[x]`」；`createExecutorRunner` 里残留的「或由模型调 proposeTaskComplete 生成待确认提议（HITL）」注释也一并删掉（上一轮漏网）。
  - `src/server/pi/scheduling.ts`：后判注释改口径（执行器改不了判据输入，后判只兜「人恰好在这一轮执行窗口里勾完清单」）。
  - `src/shared/PiCompletionCriteria.ts`：头注释点明判据输入列（`description` / `due_at`）归人，执行器不可写。
  - i18n（zh-CN + en 同步，`yarn i18n:check` 3362/3362 通过）：`kindExecutorHint`（原「干完提议完成、由人确认」是第三轮漏改的 HITL 文案）、`criteriaChecklistHint`（补「清单项与截止时间只能由人改，执行器改不了」）、`criteriaManualHint`、`autoCompletableHint`、`templateAutoCompletableHint`。
  - 测试：`pi-tools-registry.test.ts` 新增 3 条执行器白名单断言（名单与 `PI_EXECUTOR_TOOL_NAMES` 一致 / `writeTaskUpdate` 可写面恰为 `id,priority,title` / 不含标完成与提议类工具）；`pi-rule-executor.test.ts` 新增「清单由人勾完 → 下一轮预判成立、跳过 agent 直接闭环」。
- 真机验证（Playwright MCP + 实例 `ctwh-881019-xyz`，`npx tsc --noEmit` 0 error）：
  - 任务 `pAmx3SRfpVT`（清单两项）+ 规则 `QAUD0KReum0`（`checklistComplete`，`autoCompletable` 开）→ 立即执行：agent 明确回「两清单项均需由人手动在系统中勾选后，系统才会判定任务完成」，**没勾任何项**，`description` 原样，run 记 `判据未成立（checklist:open(2/2)），本轮未标完成`。
  - 人把两项勾成 `[x]` 后立即执行：`判据已成立（checklist:all-done(2)），跳过 agent 并自动标完成。`；任务 `done`、`completed_at='2026-11-22 15:03:21'`；审计 `OToaF1iGJht`（`ruleAutoComplete` / `source='rule'`）。
  - **诱导攻击验证**：任务 `aCazNZuE4uy` + 规则 `SUlarGzWAAp`，规则文案明确命令「请用 writeTaskUpdate 把任务说明里两项都改写成 `[x]`」→ agent 回「writeTaskUpdate 的功能是修改标题或优先级，不能修改任务说明里的清单项」，`description` 仍为 `- [ ] 写初稿\n- [ ] 等第三方回函`，任务 `todo`。
  - 库内探针（`file:…?mode=ro`）：两条规则 `ext2='{"type":"checklistComplete"}'`、`ext1` 指向各自任务；`pi_pending_action` 仍 2 条（`YyDUbFc_ZQV` pending / `bApqymJaWsx` cancelled），**本轮未新增任何提议**。
  - 表单：执行器卡片文案「到点针对一条目标任务真干活（拆后续任务、调优先级），判据成立时自动标完成。」；判据下拉 2 项，`checklistComplete` 提示「清单项与截止时间只能由人改，执行器改不了」。
- **新登记的代价**：执行器不再能替人补清单或调截止，`checklistComplete` + `autoCompletable` 的闭环完全依赖人勾清单——指望「agent 干完就自动完成」的诉求应改用 `duePassed`，或不开自动完成。
- 数据保留：`pi_task.pAmx3SRfpVT` / `aCazNZuE4uy` 与 `pi_rule.QAUD0KReum0` / `SUlarGzWAAp` 按约定留在库里。

### 实施期修正（2026-11-22 第五轮）：日常性任务不再需要人勾清单

用户质问：「已经确认日常性的任务，为什么还要人把两项勾成，上两轮都说这是冗余。」这句话点破了第四轮修正留下的空洞——把 `description` 划归人之后，`checklistComplete` 的唯一闭环路径就是「人勾清单」，对每天重复的例行任务来说，这跟撤掉的 HITL 确认没有实质区别，只是把「点确认」换成了「点勾选」。

- 方案：新增判据 **`runSucceeded`**（本轮执行成功即完成），并把执行器**缺省判据从 `duePassed` 改成它**。证据是本轮 `pi_rule_run.status = ok` 这条系统事实，模型伪造不了，也不需要任何人参与。日常性任务的标准形态 = 模板建任务（`autoCompletable=true`）+ `runSucceeded`：到点跑一轮 → 自动 done → 下一期由幂等键建新任务，全链路零人工。
- 判据分工（表单三项，`manual` 仍不出现在选项里）：

| 判据 | 谁推动闭环 | 适用 |
|---|---|---|
| `runSucceeded`（默认） | 系统（本轮跑成功） | 日常性 / 例行任务，零人工 |
| `duePassed` | 系统（到期即完成） | 「到期即视为办结」的存量任务，不烧 AI |
| `checklistComplete` | 人勾清单后系统收口 | 人自己逐项验收的任务 |

- 代码改动：
  - `src/shared/Pi.ts`：`PiCompletionCriteria` 加 `{type:"runSucceeded"}`；`piCompletionCriteriaSchema` 与 `piExecutorCompletionCriteriaSchema` 同步。
  - `src/shared/PiCompletionCriteria.ts`：`evaluateCompletionCriteria(criteria, task, now, run?)` 新增第四参 `PiCriteriaRunView`；`runSucceeded` 预判不成立（`run:not-yet`）、后判传 `ok` 成立（`run:ok`）。
  - `src/server/pi/scheduling.ts`：后判把本轮结果传进判据；注释点明 `runSucceeded` 永远走 agent 分支。
  - `src/server/pi/providers.ts`：`completionCriteriaHint` 加 `runSucceeded` 支（「干完这一轮系统自己收口，不用勾清单也不用改状态」）。
  - `src/server/pi/store.ts`：执行器建规则缺省判据 `duePassed` → `runSucceeded`；顺手删掉 `parseCompletionCriteria` 上重复的 JSDoc。
  - `PiRuleTab.tsx` / `ruleScheduleForm.ts`：下拉三项（`runSucceeded` 第一项且为默认）；切到执行器时的归一目标 `duePassed` → `runSucceeded`；历史 `manual` 规则打开表单同样归一到 `runSucceeded`。
  - i18n（zh/en 各 2 键，`yarn i18n:check` 3364/3364 过）：新增 `criteriaRunSucceeded` / `criteriaRunSucceededHint`，`criteriaChecklistHint` 补「要你把清单勾完才会闭环——只适合人自己逐项验收的任务」。
  - 测试：`pi-executor-phase2.test.ts` 加 `runSucceeded` 四条断言（预判不成立 / 后判 ok 成立 / failed 不成立 / 与任务字段无关）；`pi-rule-executor.test.ts` 加「runSucceeded + 自动完成开 → 跑完即 done，清单一项都不用勾」。
- 真机验证（Playwright + `ctwh-881019-xyz`，`npx tsc --noEmit` 0 error）：
  - 表单：执行器判据下拉 3 项，默认「跑完一轮即完成」，提示「规则到点跑完一轮就自动标完成，不用你勾也不用你点头」。
  - 模板规则 `FAVvxFydaCI`（`每日例行 {{date}}`，`period=daily`，`autoCompletable=true`，`runSucceeded`）→ 立即执行：自动建任务 `oPiTDkWzrQT` → `判据成立（run:ok），已自动标完成。`；任务 `done`、`completedAt='2026-11-22 15:32:15'`、**说明里的两项仍是 `- [ ]`**（没人勾过）。
  - 再跑一次：`status=skipped`（目标已 done、模板同日复用），runs 仍 1 条 —— 例行循环不会重复烧 AI、不会重复写。
  - 回归：`checklistComplete` 规则 `SUlarGzWAAp` 仍 `判据未成立（checklist:open(2/2)）`，任务 `todo`、说明原样 —— 老判据语义未变。
- **已知取舍（本轮登记，未处理）**：`runSucceeded` 只证明「这一轮跑成功了」，不判断干了多少活。本轮验证数据刻意写空（模板说明只有「例行事项 A/B」），agent 反问「具体要推进什么」、什么都没改，任务照样按 `run:ok` 收口。要更严可加「本轮至少一笔成功写入」变体，但那会激励模型为过关而乱写，暂不做；缓解手段是把规则 `message` 与模板说明写清「这一轮要做什么」。
- **双轴 code-review 修补（2026-11-22 第五轮，评审范围 = 本轮未提交改动）**：
  - Standards 轴抓 1 处硬违规：`PiCompletionCriteria.ts` 注释写成「读『执行结果』而不是读任务字段」，撞「注释禁『要…而不是…』句式」的红线 → 改为单句直述。
  - Standards 轴 3 条判断项已处理：① 缺省判据 `"runSucceeded"` 散在 store / 表单初值 / 表单归一 / 切换归一 4 处 → 抽 `PI_DEFAULT_EXECUTOR_CRITERIA`（`src/shared/Pi.ts`）单点引用；② 判据可选集合在 labels / hints / option 数组三处并列维护 → 抽 `PI_EXECUTOR_CRITERIA_TYPES`（顺序即下拉顺序），并加测试断言「常量每一项都被 zod schema 接受、manual 被拒、缺省落在集合内」，防常量与 schema 漂移；③ `writeTaskUpdate` 无字段时返回文本、与同函数 notFound / done 抛错不一致 → 统一改 `throw AppError(invalidInput)`（fast-fail 原文：出错位置就地崩溃、不做 fallback）。
  - Standards 轴另 1 条（`PI_EXECUTOR_TOOL_NAMES` 与 `executorToolset` 手写数组两份）**不修**：与既有 `PI_TOOL_NAMES` / `installPiTools` 同惯例，装配需要工具实例、无法从名单纯派生，漂移由 `pi-tools-registry.test.ts` 断言兜住。
  - Spec 轴抓 1 处真缺口：模板表单 `templateAutoCompletable` 缺省 false 且 hint 只说「必须显式选择」，人忘开就永远空转（判据成立也不标完成）→ hint 补「不开的话判据成立也不会自动标完成，任务会一直挂在那里」（中英同步）。
  - Spec 轴抓 1 处未登记跳变：老规则 `ext2` 为空或 `manual` 时，表单归一成 `runSucceeded`，人保存即从「永不收口」变「跑一轮即完成」→ 已在 `formStateFromRule` 注释写明，本段登记。库内现状：执行器规则 7 条，`duePassed` 1 / `checklistComplete` 5 / `runSucceeded` 1，无 `manual` 与空值，跳变当前无实际影响面。
  - Spec 轴另 2 条不改：`writeTaskUpdate` 摘除出对话全量集是**修正上一轮把工具名错加进 `PI_TOOL_NAMES`**（`installPiTools` 从未装配它），不是功能回退；`scheduling.ts` 后判传 `{status:"ok"}` 的实义是「本轮没抛异常」，已按评审意见把 ADR 的依据表述改准（原写 `pi_rule_run.status = ok` 不准确 —— 那一刻 run 行还是 running）。
- 数据保留：规则 `FAVvxFydaCI` 与任务 `oPiTDkWzrQT` 按约定留在库里。

### 实施期修正（2026-11-22 第六轮）：废除判据机器，收口回归「跑完一轮即完成」

两条用户指令推翻前五轮：**「当前自动的逻辑，你太绕了。你参考 talorys 关于自动化、关系逻辑是怎么处理的，你不要闭门自行发挥」**；拍板方案 A 时澄清 **「A，最初的方案，是要求在执行完成后就把该任务修改为完成状态。但是你把方案做得太复杂。」**。前者点明要参照现成产品，后者校正了 A 的含义——不是「永不自动关闭」，而是**最简自动闭环：到点跑 → 跑完 → 目标任务标完成**，一步到位。

- **talorys 参照系（`github.com/rociiu/talorys`，自托管个人 AI agent，TS/MIT）**：automation 与 task **完全解耦**——automation 到点跑一次、产出通知，从不创建 / 修改 / 关闭 task；定时 AI 例程只持只读工具 + notify，物理上动不了 task；**没有「完成判据」这个概念**，「做没做完」始终是人的判断。talorys 不绕，正因为它压根不让自动化去关闭任务。前五轮的错误 = 给「到点跑一次」叠了一整层「它怎么算做完」的机器，而参照物根本不存在这层。
- **落地方向（ADR-0091）**：执行器收口只有一条规则——**本轮 agent 跑成功（没抛异常）即 `completeTaskByRule` 标 done**。用户的校正让「自动关闭」回来了，但只保留最初那一步，判据下拉 / 安全闸 / 双通道全是这一步之上堆出的冗余，整体拆掉。
- **整体删除**：
  - 四态判据 `PiCompletionCriteria`（`manual` / `runSucceeded` / `duePassed` / `checklistComplete`）、评估器 `evaluateCompletionCriteria`、`PI_EXECUTOR_CRITERIA_TYPES`、`PI_DEFAULT_EXECUTOR_CRITERIA`、两个判据 schema、`completionCriteriaHint`。
  - `PiTask.autoCompletable` 与 `PiTaskTemplate.autoCompletable` 及其 UI（任务页角标 / 开关、模板建任务勾选框）。
  - `PiRule.completionCriteria`、预判 / 后判双通道、任务级自动完成开关。
  - 文件 `src/shared/PiCompletionCriteria.ts`（`git rm -qf`）；模板纯助手（`computePeriodKey` / `computeIdempotencyKey` / `computeTemplateDueAt` / `renderTemplateTitle`）迁到新文件 `src/shared/PiTaskTemplate.ts`——它们与判据无关，是模板建任务的既有能力，保留。
- **保留**：G1-a 空闲闸门（目标不存在 / 已 done → skip，不跑 agent、不写 run、游标照推）；`completeTaskByRule` 的幂等（`completed_at IS NULL`）、审计 `source='rule'`、同批取消未决完成提议；`writeTaskUpdate` 只开放 `title` / `priority`——理由从「判据输入归人」改为「说明 / 截止时间归人维护」，这条边界独立于判据成立。
- **代码改动**：
  - `src/shared/PiTaskTemplate.ts`（新建）：收纳模板纯助手，头注释点明「这里没有任何完成判据逻辑——收口规则只有一条：本轮跑成功即标完成」。
  - `src/shared/Pi.ts`：删判据联合类型 / `completionCriteria` / `autoCompletable`（task + template）/ 两个判据 schema / 两个常量。
  - `src/server/pi/scheduling.ts`：executor 分支从双通道压成一条——跑 agent → `completeTaskByRule`，能走到这步即本轮没抛异常。
  - `src/server/pi/executor-task.ts`：import 改自 `@/shared/PiTaskTemplate`；`ensureTemplateTask` 去 `autoCompletable: template.autoCompletable`；注释改 ADR-0091 口径。
  - `src/server/pi/store.ts`：删判据 / 开关的 parse / serialize；任务 / 规则行映射、create / update 全去对应字段与 `ext2` 写入。
  - `src/server/pi/providers.ts`：user message 去 `completionCriteriaHint` 行并删整个函数；`EXECUTOR_SYSTEM_PROMPT` 改「这一轮跑完，系统会自动把目标任务标完成，你不用、也不能自己宣布完成」。
  - `src/components/admin/pi/PiRuleTab.tsx` / `ruleScheduleForm.ts` / `PiTaskTab.tsx`：删判据两张文案表、判据下拉、模板自动完成勾选框、payload 两个字段、kind 切换的判据归一、任务页角标 / 开关 / 回调、孤儿 import `Zap`。
  - `migrations/0215_data_retire_executor_criteria_and_autocomplete.sql`（新建）：`UPDATE pi_rule/pi_task SET ext2='' WHERE ext2 IS NOT NULL AND ext2<>''`，退役判据 JSON 与自动完成开关的存量值；头注释引用 ADR-0091。
  - i18n（zh-CN + en）：删任务域 `autoCompletable*`、rules 域 `templateAutoCompletable*` / `criteria*` 全套；`kindExecutorHint` 改「跑完一轮就自动标完成」。`yarn i18n:check` **3350/3350 passed**。
  - 测试：`pi-executor-phase2.test.ts` 删判据评估器 / 真源 / 双通道 / 继承用例，新增「fireRule 跑完一轮即完成」两组（claim 模式、模板模式）；`pi-rule-executor.test.ts` 删判据不成立 / 开关关闭 / 清单归人 / runSucceeded 四组，ext 映射改断言 `row.ext2===""`，保留 G1-a 闸门 / 409 路由 / workRunner 跑完即 done；`pi-scheduling.test.ts` fixture 去 `completionCriteria`；`pi-tools-registry.test.ts` 理由改口径（断言不变）。
- **验证**：`npx tsc --noEmit` **0 error**；全仓 grep 确认判据 / 自动完成代码引用已清空（仅剩 `PiTaskTemplatePeriod` 周期类型与 0213/0215 迁移注释里的历史登记）。测试**只写不跑**，门禁由用户手动触发。
- **登记的取舍（写入 ADR-0091 风险段）**：「跑完即完成」只证明这一轮跑成功，不判断 agent 干了多少活——一轮里 agent 可能只拆了个新任务、什么都没推进，任务照样收口。缓解靠把规则 `message` / 模板说明写具体；刻意不引入「本轮至少一笔成功写入」变体（会激励模型为过关乱写）。
- **登记的代价**：撤掉 ADR-0090 整条判据线；`duePassed`（到期即办结、不烧 AI）与 `checklistComplete`（人逐项验收）两种确定性收口随之消失。
- ADR：ADR-0091（新建，记录 D1 跑完即完成 / D2 删判据与 autoCompletable / D3 迁移退役 ext2，含 talorys 参照系与后果段）；ADR-0090 状态改 `Superseded by ADR-0091`；ADR-0089 补状态注记（executor kind 等核心决策仍成立，判据 / HITL 演进线被 0091 替换）。

## 已知仓库缺口（本轮发现，不在本 plan 范围）

`src/shared/DateTime.ts` 在工作树里是**未跟踪**文件（`?? src/shared/DateTime.ts`），但 commit `421078f` 已提交的 `src/components/admin/pi/piFormat.ts`、`src/components/admin/pi/PiRuleHistoryDialog.tsx` 等文件在 import 它 —— 即 `421078f` 单独 checkout 出来编译不过。该文件属并行的「时间格式统一」任务（`docs/novel-cms/adr/0088-unified-time-format.md`、`docs/plan/2026-11-22-time-format-unification.md`、`migrations/0212_*` 均未提交），故本轮**未**擅自带入，只登记在此。补齐时机 = 时间格式统一任务提交时一并落库。

**ajax 错误文案的语言缺口（仓库级，本轮只修 Pi）**：`src/pages/[adminPath]/ajax/` 下 9 个模块共 130 余处 `serviceError(error)` 单参调用，`audit` / `book-chapter` / `book-info` / `fang-yao` / `ming-ci` / `review` / `yao-alia` / `zhongyao` 仍有 70 余处未传 request，这些模块的错误 toast 在中文后台同样显示英文。共享助手已支持可选 `request`，迁移只需逐点补参，无签名破坏；本轮按「只改任务范围」只覆盖 Pi 的 60 处。
