# 功能：Pi 规则执行器——规则到点执行任务并闭环状态 + 规则自动建任务

> 本文档是 Phase 1 历史设计快照，其中判据 DSL / `autoCompletable` / `proposeTaskComplete` HITL 收口已被 ADR-0090、ADR-0091 推翻。执行器当前口径以 ADR-0091 为准：跑成功即标完成，白名单含 `writeTaskComplete`（AI 可主动标 done），fireRule 调 `completeTaskByRule` 兜底。下方 Phase 1 段落保留作历史记录，不代表现行实现。

- **状态**：规划中（📋 待用户审核，未动代码）
- **日期**：2026-11-22
- **关联 ADR**：[ADR-0089](../novel-cms/adr/0089-pi-rule-executor-task-closure.md)（本轮新增，与本文档同批提交审核）
- **迁移号**：0213（下一个可用号，接 0212）

## 背景：现状与问题

用户在 Pi 自动化（`pi_rule`）里观察到：一条每日 `digest` 规则反复报同一个任务，即使该任务截止时间已过。

排查结论（`docs/agents/` + 本轮代码核对）：

- digest 是**报告器**，不是执行器。`fireRule` 的 digest 分支（`src/server/pi/scheduling.ts:305-309`）只做 `buildDigest`（纯 SELECT 聚合，`store.ts:1514`）→ 序列化成通知，**全程无一条 UPDATE/INSERT 碰 `pi_task`**。
- 三种规则（`reminder` / `digest` / `agent_prompt`）**全部只读**：`reminder` 把固定文案存进 run.result；`digest` 只读聚合；`agent_prompt` 是**无工具的裸 LLM 调用**（`src/server/pi/providers.ts:397`，`models.complete` 单发单收，没挂工具层）。
- 任务状态只能手动改：对话里 `writeTaskComplete` 工具，或后台任务页。规则自动化**不产生任何任务写入**。

**问题本质**：这一版 Pi 自动化的定位是「提醒器 + 摘要器」，不是「执行器」。用户要的是后者——规则到点**真的去执行一个已知任务、执行完自动闭环状态**，而不是天天重复报同一件没标 done 的事。

## 用户拍板的范围（2026-11-22 对话确认）

| 决策点 | 用户选择 | 含义 |
|---|---|---|
| 自动完成判据 | **(b) 明确可机检的条件** | 拒绝「AI 自评完成」；完成必须由**确定性的、机器可判定的条件**触发，不靠模型主观判断 |
| 自动完成开关 | **按建议**：只对打了 `auto_completable` 标记的任务生效 | 不是所有任务都能被自动标 done，给任务一个显式开关 |
| 范围 | **连「规则自动创建任务」也要** | 不只「执行已存在的任务并标 done」，还包括规则自己按模板建任务 |
| 交付形式 | **正式设计文档，先审后做** | 本文档，不直接动代码 |

**用户特别纠正的概念边界（必须遵守）**：
- **digest / executor 类**：任务是**已知的、固定的** → 适合自动执行 + 自动闭环状态。
- **agent_prompt 类**：任务是**未知的、开放的** → 保持「跑一次出文本、人来看」,**不自动闭环**。
- 两者不可混。本轮**不改动 `agent_prompt` 的无工具现状**，新增一个独立的执行器规则类型。

## 落点

- **层级**：`src/server/pi/`（执行器、store）+ `src/shared/Pi.ts`（schema/类型/常量）+ `migrations/0213`（DDL）+ `src/client`（规则表单、任务页来源标识、待确认页复用）
- **分层约束**（AGENTS.md §3）：
  - 调度数学已在 `src/shared/PiSchedule.ts`（前端预览与后端共用），本轮不改；
  - 执行逻辑落 `src/server/pi/`（依赖 D1 / 绑定 / DO，只能 server）；
  - schema / 类型 / 常量落 `src/shared/`（server 与 client 共用，不 import server）；
  - 规则表单、任务页、待确认页的 UI 落 `src/client/`。
- **是否新增模块**：否。扩展既有 `src/server/pi/`，新增 1 个执行器模块文件 + 改 store / handlers / tools 装配。不新建顶层目录。

## 查重与扩展点

- **执行器工具层**：复用既有 `writeTask` / `writeTaskComplete`（`src/server/pi/tools.ts:570/621`，已带审计 + 并发守卫）。执行器规则**挂同一套工具子集**，不新写落库逻辑——禁造轮子。
- **HITL 闸门**：复用既有 `pi_pending_action`（`src/server/pi/pending-actions.ts`：propose/confirm 两段式、互斥、版本守卫、TTL、审计四镜像）。**扩展它支持第二种工具**（任务完成提议），不新建并行机制。
- **cron 入口**：复用 `scanDueRules`（`scheduling.ts:359`）与每分钟 cron（`maintenance.ts:116`），只加一个 kind 分支，不新增调度通道。
- **对应扩展点**：加 D1 迁移（0213）+ 加权限码（执行器规则沿用规则页既有 `pi-rules:manage`，任务写入沿用 `pi-tasks:manage`——**不加新权限码**，因为是同一批资源的新写入方，不是新页面）。
- **加页面必做 `AdminPageGuards.ts` 登记**：本轮不加新页面（规则页 / 任务页 / 待确认页都已有），故不触发。待确认页**已有**（列 `pi_pending_action`），本轮只让它多显示一种 action 类型。

## 设计

### 数据模型（迁移 0213）

沿用项目惯例：**新语义走 `ext_*` 预留列**（`pi_task` / `pi_rule` 各有 `ext1~ext10`，0205 预留；`pi_note.ext1` 存标签 JSON 是先例，ADR-0086），**能不新增列就不新增**，避免宽表继续膨胀。

**`pi_rule` 新增语义（走 ext 列，字段名在 `src/shared/Pi.ts` 定义常量映射）**：

| 语义 | 存储 | 说明 |
|---|---|---|
| 规则类型 | `kind`（既有列） | 新增枚举值 `executor` |
| 执行器提示词 | `message`（既有列，复用） | 告诉执行 agent 这次要做什么（它有工具，能读任务、能调 write 工具） |
| 关联任务模板 / 目标 | `ext1` = JSON | 见下「关联模型」 |
| 完成判据 | `ext2` = JSON | 见下「完成判据」 |

**`pi_task` 新增语义（走 ext 列）**：

| 语义 | 存储 | 说明 |
|---|---|---|
| 来源规则 | `ext1` = rule id | 任务由哪条规则创建 / 认领，可追溯（审计需要） |
| 允许自动完成 | `ext2` = `"1"` / 缺省 | **`auto_completable` 开关**：缺省 = 不允许，必须人确认 |

**关联模型（Phase 1）**：一条 `executor` 规则**认领一条目标任务**（1:1，最简）。
- 规则 `ext1` 存 `{ taskId?: string }` —— 指向一条已存在任务（用户在规则表单里选），执行器到点针对它工作。
- Phase 2 扩展为 `{ template: {...} }` —— 规则到点**按模板自动建任务**（见 Phase 2 节）。

**完成判据（方案 b：明确可机检）**：规则 `ext2` 存 `{ completionCriteria }`，**Phase 1 判据 = 人写的确定性条件，由代码判定，不由 agent 自评**。Phase 1 支持的判据形态（保守起步）：
- `{ type: "manual" }` —— 无自动判据，执行器干完活后**提议完成**（走 HITL，人确认）。**这是默认。**
- Phase 2 再加可机检判据形态（如 `{ type: "subtasksAllDone" }`、`{ type: "duePassed" }`），每加一种都是一个确定性纯函数。**Phase 1 只落地 `manual`，把「可机检判据」的 DSL 设计留给 Phase 2 单独审**——避免一步到位引入一个 AI 自评的伪 (b)。

> ⚠️ 诚实标注：用户选的是 (b)「明确可机检的条件」。**Phase 1 交付的是「人确认」(HITL)，还不是真正的「机器自动判据」**。真正 (b) 需要 Phase 2 的判据 DSL。本节不掩盖这点——Phase 1 先把执行 + 闭环的管道打通（用 HITL 兜安全），Phase 2 再把「人确认」替换成「机器判据」。这个取舍写进 ADR-0089 待审。

**两个开关的关系（G2，审查补：避免字段撞车误读）**：

`pi_rule.ext2`（完成判据）与 `pi_task.ext2`（auto_completable）是**两个不同层级的开关**，不冲突、不冗余：

| 开关 | 存哪 | 管什么 | 谁设 |
|---|---|---|---|
| `pi_task.ext2` = auto_completable | 任务上 | **这条任务允不允许被自动标 done**（安全总闸） | 建任务时定（人建默认关；规则建继承模板，见 G4） |
| `pi_rule.ext2` = completionCriteria | 规则上 | **满足什么条件才算完成**（判据形态） | 建规则时定（Phase 1 只有 `manual`） |

判定优先级（执行器标 done 前必须同时满足）：
- `auto_completable=true`（任务允许）**且** 判据成立（规则条件满足）→ 才走自动/提议完成。
- 任一不满足 → 回退到「人手动」：`auto_completable=false` 直接不碰 done；判据=manual 则走 HITL 提议。

> 设计意图：`auto_completable` 是**任务维度的安全闸**（防止任何规则绕过人），`completionCriteria` 是**规则维度的逻辑判据**（定义什么叫干完）。两者正交，缺一不可——即使规则判据未来支持全机检，任务没开 `auto_completable` 也不会被自动标 done。

### 规则自动建任务（Phase 2，G3 + G4 审查补）

用户拍板「连规则自动创建任务也要」。Phase 1 只做「认领已有任务」，Phase 2 扩展「规则到点按模板建任务」。两个必须先定义清楚的点：

**G3 幂等 / 去重（防重复建任务）**：
- **风险**：每日/每周规则若每次到点都无条件 INSERT，会堆出大量重复任务（正是原始痛点「反复报同一件事」的建任务版）。
- **去重键**：规则 `ext1.template` 里带一个**业务幂等键**（如 `{ idempotencyKey: "weekly-report-<year>-<week>" }`），执行器建任务前先按 `(source_rule_ext1, idempotencyKey)` 查是否已建，已建则 skip。
- **落地方式**：`pi_task.ext1` 存 `{ ruleId, idempotencyKey }`，建任务用「查存在 → 不存在才 INSERT」，不做 upsert（fast-fail，撞唯一约束就报错不静默吞）。Phase 2 需配一条部分唯一索引或应用层查重（届时 ADR 补）。**Phase 2 实现时的修正**：幂等键改落 `pi_task.ext3`，索引用**全量**唯一索引（部分索引会让点查退化成全表扫描，EQP 实测见 ADR-0090 D2）。
- **模板里带显式窗口语义**：模板可声明「这条任务代表一个周期」（如 `period: "weekly"`），执行器按当前周期算 idempotencyKey，同周期只建一次。

**G4 auto_completable 继承**：
- 规则自动建的任务，其 `pi_task.ext2`（auto_completable）**继承自规则模板声明**：`ext1.template.autoCompletable`（模板里显式写 true/false，缺省 false）。
- **不许在模板里含糊**：模板必须显式表态——自动建的任务将来能不能被自动标 done。缺省 false = 安全默认（建出来的任务仍走 HITL 人确认）。
- 与 G2 正交关系一致：即使模板声明 `autoCompletable=true`，仍需规则 `completionCriteria` 成立才真正自动标 done；否则回退 HITL。

> Phase 2 这两点是「自动建任务」不重演「反复建/反复报」的关键：G3 管**不重复建**，G4 管**建出来的任务闭环不越权**。Phase 2 立项时须与判据 DSL 一并单独出方案审。

### 任务自动化生命周期（G1，审查补：这是「适配自动化管理」的核心）

用户最初的问题就是「任务没标 done → 摘要天天重复报」。执行器若不定义任务在自动化里的**生命周期终点**，会把同一个问题换个形态重演（执行器天天对同一条 done 之前的任务反复跑）。故任务在自动化管理里必须有明确的**状态机 + 退出条件**：

```
[规则创建/认领] → todo → (执行器到点执行) → in_progress? → 完成
                                                              ├─ auto_completable + 机检判据成立 → done（自动，Phase 2）
                                                              └─ 否则 → propose → 人确认 → done
done 之后：任务退出自动化视野
  - digest 不再列它（listDigestTasks 只取 status IN ('todo','in_progress')，store.ts:1522 已保证）
  - executor 规则不再对它跑：见下游标 G1-a
```

**G1-a 规则游标随任务 done 收敛（本轮必须定义）**：一条 executor 规则认领的目标任务一旦 `done`，规则不应再对它触发。Phase 1 两种收口方式（执行器 `fireRule` 开头先查任务状态）：
- 目标任务 `status='done'` → 规则本轮 **skip**（不跑 agent、不写 run），`next_run_at` 照常推进（保持心跳但不干活）。**这是默认行为。**
- 若规则本意是「一次性把这条任务做完」，用户应在任务 done 后**手动停用规则**（`enabled=0`）；Phase 1 不自动关规则（避免误关一个用户还想复用的执行器）。

> 这条直接回应原始痛点：done 任务**既不进摘要、也不再被执行器碰**，自动化视野自然收敛，不会反复报/反复跑。

### 执行流程

```
每分钟 cron（maintenance.ts:116）→ scanDueRules（scheduling.ts:359）
  → fireRule(kind=executor)：
     0. 前置闸门（G1-a）：查目标任务状态，done 则 skip（不跑 agent、不写 run），next_run_at 照常推进
     1. 组装执行 agent：挂工具白名单 + 规则 message 当 prompt + 关联任务上下文
     2. agent 跑（有工具循环，能读任务、能调 write 工具干活）
     3. 执行器不自行标 done：
        - auto_completable=false（默认）→ propose 任务完成 → 写 pi_pending_action → 人确认
        - auto_completable=true 且判据=manual → Phase 1 仍走 propose（诚实降级，见上）
        - Phase 2：auto_completable=true 且机检判据成立 → 直接标 done（writeTaskComplete 同款审计）
     4. run.result 记 agent 干了什么 + 是否触发完成提议
```

**工具白名单**（执行器 agent 能调的，Phase 1）：`taskList` / `taskGet`(读) + `writeTask` / `writeTaskComplete`(写) + `timeNow`。**不给** `writeFact` / `writeNote` / `proposeRuleChange`——执行器规则只管任务域，越权工具一律不给（无人监督跑，最小权限）。

### HITL 安全边界（核心）

无人监督的 cron 写库 = 最大风险。三条闸门：

1. **默认不自动标 done**：`auto_completable` 缺省 = 不允许。执行器干完活只能**提议**完成，写 `pi_pending_action`，人在待确认页点头才真正标 done。复用 `pending-actions.ts` 的 propose/confirm/互斥/版本守卫/TTL 全套。
2. **扩展 `pi_pending_action` 支持第二种 tool**：现在 `tool` 硬绑 `PI_RULE_ACTION_TOOL`（`proposeRuleChange`）。Phase 1 加 `PI_TASK_COMPLETE_TOOL`，`target_id` 指向 `pi_task.id`，`payload` 存 `{op:"complete", expected:{status, completed_at}}` 指纹。confirm 分支按 `tool` 路由到「标任务 done」而非「写规则」。审计四镜像（`prepareActionLog`）照旧，`source` 标 `rule`（区别于人手 `user`）——可追溯「这条 done 是规则提议、人确认的」。
3. **agent_prompt 完全不动**：它保持无工具、出文本、人来看。执行器是新 kind，不污染它。

## 影响面

- **`src/shared/Pi.ts`**：`PI_RULE_KINDS` 加 `"executor"`；`piRuleCreateSchema` / `piRuleUpdateSchema` 加执行器字段（`linkedTaskId` / `completionCriteria` / 关联任务模板 Phase 2）；`PiRule` 接口加对应字段；新增 `PI_TASK_COMPLETE_TOOL` 常量。
- **`src/server/pi/tools.ts`**：`PI_TOOL_NAMES` 可能不变（执行器 agent 复用既有工具子集，不新增工具名）；但需把「执行器 agent 的工具白名单」抽成可复用的装配函数（现在 `installPiTools` 是给对话 DO 用的全量集）。
- **`src/server/pi/providers.ts`**：`createAgentPromptRunner` 旁边加 `createExecutorRunner`（有工具循环的版本）。
- **`src/server/pi/scheduling.ts`**：`fireRule` 加 `executor` 分支（调 `createExecutorRunner`）；`PI_RULE_KINDS` 相关分支补 executor。
- **`src/server/pi/pending-actions.ts`**：`proposeRuleChange` 泛化成 `proposeAction`（支持 rule / task 两种 tool）；`confirmPendingAction` 按 `tool` 路由。
- **`src/server/pi/store.ts`**：executor 规则创建/读取走 ext 列映射；任务写入来源 `ext1`。
- **`src/server/maintenance.ts`**：`scanDueRules` 的 runner 传执行器版本。
- **`migrations/0213_*.sql`**：纯注释性迁移（ext 列已存在，主要是登记新语义 + 可能给 `pi_pending_action` 加索引/约束）。**无宽表加列**。
- **前端**：规则表单加「执行器」类型选项 + 关联任务选择 + auto_completable 开关；任务页显示「来源规则」标识；待确认页支持显示任务完成提议。
- **i18n**：新键（执行器类型名、表单字段、待确认页任务完成文案）双语。

## 上游隔离

- 全部改动在 `ext_*` 列 + Pi 专属文件（`src/server/pi/*`、`src/shared/Pi.ts`），**上游 origin=andylxy/microfeed 不含 Pi 模块**，无冲突面。
- 架构决策：**先写 ADR-0089 再引用**（新增规则 kind + 规则执行器化 + pending_action 泛化到第二种 tool，属架构级取舍，check-adr.ts 会扫 migrations 注释里的 `ADR-NNNN`）。ADR 状态 `Proposed`，随本文档同批交审。

## 分期交付

| 阶段 | 内容 | 闭环方式 |
|---|---|---|
| **Phase 1**（本轮立项） | executor 规则 kind + 规则认领已有任务 + 执行器 agent（工具白名单）+ 完成走 HITL 提议/确认 | 人确认闭环 |
| **Phase 2** | 规则按模板**自动建任务**（`ext1.template`）+ 可机检完成判据 DSL（`ext2.completionCriteria`）+ `auto_completable=true` 时自动标 done | 机器判据闭环 |

Phase 1 与 Phase 2 **分开审、分开做**。本文档先只让 Phase 1 进入可实现状态；Phase 2 的判据 DSL 是独立设计点，届时单独出方案。

## 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`。
- 自验用只读探针（`EXPLAIN QUERY PLAN`、行数），数字写进代码注释或本 plan。
- [x] 写出对应测试（不运行）：executor 规则 fireRule 分支、pending_action 双 tool 路由、auto_completable 开关、ext 列映射（`tests/unit/pi-rule-executor.test.ts`）
- [ ] 只读探针数字已记录（pi_pending_action 现有行数、pi_rule ext 列占用、迁移 0213 EQP）
- [x] ADR-0089 已写并随批提交（`docs/novel-cms/adr/0089-pi-rule-executor-task-closure.md`）

## 完成记录（做完后补，必须绑真实证据）

- 实际改动文件（Phase 1，与「影响面」对账）：
  - 共享契约：`src/shared/Pi.ts`（executor kind / PiExecutorRuleExt / PiCompletionCriteria / PiTaskCompleteProposal / 两 schema 加 linkedTaskId+completionCriteria / PI_TASK_COMPLETE_TOOL）
  - 迁移：`migrations/0213_schema_pi_rule_executor_task_closure.sql`（纯语义登记，无 DDL）
  - 服务端：`src/server/pi/store.ts`（ext 列真实读写映射）、`pending-actions.ts`（proposeTaskComplete + confirm 按 tool 路由）、`tools.ts`（工具 builder 重构 + executorToolset + taskCompleteProposalTool）、`providers.ts`（createExecutorRunner 有工具循环）、`scheduling.ts`（fireRule executor 分支 + G1-a 闸门）、`src/server/maintenance.ts`（cron 接线传 executor runner）
  - 前端：`PiRuleTab.tsx`（执行器类型 + 关联任务下拉）、`ruleScheduleForm.ts`（linkedTaskId state）、`PiTaskTab.tsx`（来源规则标识）、`PiPendingActionsTab.tsx`（任务完成提议文案）、`NotificationCenter.tsx`（executor 图标）
  - i18n：`zh-CN.ts` / `en.ts`（执行器类型名、关联任务字段、来源规则、任务完成提议文案，双语各 7 键）
  - 测试：`tests/unit/pi-rule-executor.test.ts`（新增，只写不跑）
- 证据：
  - 改动文件 diff（`git diff --stat HEAD`，executor 相关 17 文件）：
    `973 insertions(+), 157 deletions(-)`；核心 `tools.ts` +325/-、`pending-actions.ts` +210、`providers.ts` +134、`store.ts` +138。
  - 全量 `tsc --noEmit`：`0 error TS`（2026-11-22 实测，Phase 1 全部工单 T01–T09 落地后）。
  - commit hash：`421078f`（分支 `feature/pi-ai-module`，24 文件 +1549/-163，含 ADR-0089 / plan / 迁移 0213 / 测试）。
  - 迁移门禁 `scripts/check-migrations.ts`：0213 已登记、编号连续 0108→0213；ADR 门禁 `scripts/check-adr.ts`：89 ADR，0213 引用的 ADR-0089 解析正常。
  - 测试**只写不跑**（项目红线）：`tests/unit/pi-rule-executor.test.ts` 覆盖 G1-a 闸门 skip、双 tool 路由、ext 列映射、auto_completable 缺省；门禁交用户手动触发 `.microfeed-gate-subset`。
- 结果：Phase 1 端到端管道通电——cron → scanDueRules → fireRule executor 分支 → G1-a 闸门（done 任务 / 未认领任务均 skip 不写 run）→ 有工具循环 runner 干活 → proposeTaskComplete 走 HITL 待确认 → 人确认标 done。执行器不自行标 done（诚实降级），agent_prompt 无工具现状不改。
- code-review 收口（双轴：标准 + 规格）修两处硬问题：
  1. executor 白名单移除 `writeTaskComplete`（直接标 done 的工具）——HITL 是硬闸不是软提示，不能让 agent 绕过 proposeTaskComplete 自行闭环；
  2. `linkedTaskId=null`（表单「不指定」）并入 G1-a 走 skip，不再 throw→failed 刷屏，与文案承诺一致。
- 遗留：Phase 2（规则按模板自动建任务 + 可机检判据 DSL + auto_completable=true 真自动标 done）未做，见分期交付；运行态端到端 smoke test 待用户触发门禁后补。
