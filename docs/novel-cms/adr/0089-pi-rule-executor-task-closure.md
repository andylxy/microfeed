# ADR-0089: Pi 规则执行器——已知任务域自动执行并闭环，未知域保持只读

Pi 自动化（`pi_rule`）现有的三种规则（`reminder` / `digest` / `agent_prompt`）**全部只读**：`fireRule`（`src/server/pi/scheduling.ts:260`）对 `reminder` 只回显固定文案、对 `digest` 只做只读聚合、对 `agent_prompt` 只做一次**无工具的裸 LLM 调用**（`src/server/pi/providers.ts:397`），三者都不碰 `pi_task`。结果是「每天摘要反复报同一件没标 done 的任务」——自动化只会提醒，不会执行、不会闭环。本决策新增一种**执行器规则**，让规则到点真的去执行一个**已知**任务并在满足条件时闭环其状态，同时用 HITL 闸门兜住「无人监督写库」的风险（Phase 2 判据 DSL 上线后，闸门从「人确认」换成「机检判据」，见 ADR-0090 D4）。

- 状态：Accepted（2026-11-22 用户拍板；Phase 1 已实现并提交 `421078f`）；**部分演进线被 ADR-0091 撤销（2026-11-22）**——本文档核心决策（executor kind、1:1 认领起步、审计来源 `rule`、done 退出自动化视野）仍然成立，但其中依赖判据/HITL 的演进描述已被 ADR-0091 整体替换：D3 的 HITL 降级与 ADR-0090 D4 的判据 DSL、D4 的 `auto_completable` 开关、以及「写库风险由判据把住」这条思路全部废除，收口规则回归一条「本轮跑成功即标完成」。涉及判据/开关/待确认的段落（D3、D4、D6 部分、后果/风险段相关表述）请以 ADR-0091 为准，本文档保留作为设计历史。
- 关联：ADR-0077（Pi 模块、`pi_*` 全 `T19`、账号 owner 隔离）、ADR-0079（`pi_ai_provider` 全站配置）、ADR-0080（删除即物理删 + 审计四镜像）、ADR-0084（任务三态 `todo/in_progress/done`）
- 依据：用户 2026-11-22 对话拍板（(b) 明确可机检判据 + auto_completable 开关 + 含规则自动建任务 + 先出文档后做）

## 决策

1. **D1 新增第四种规则 kind `executor`，不改造 `agent_prompt`**：
   - 用户明确划界：**digest / executor 面对已知、固定的任务域** → 适合自动执行 + 闭环；**agent_prompt 面对未知、开放的域** → 保持「跑一次出文本、人来看」，不自动闭环。
   - 因此**不**给 `agent_prompt` 接工具（那会让它从「出文本」变成「能写库」，正是用户要避免的概念混淆）。新增独立 `executor` kind，挂**工具白名单**（`taskList` / `writeTask` / `timeNow`，Phase 2 另加 `writeTaskUpdate`），跑真正的工具循环。越权工具（`writeFact` / `writeNote` / `proposeRuleChange`）不给——无人监督跑，最小权限。
   - **实施期修正（2026-11-22）**：白名单去掉了草案里的 `writeTaskComplete`（直接标 done 的工具），agent 一旦持有它就能绕过 `proposeTaskComplete` 自行闭环，等于架空人确认；`taskGet` 因通用工具集里本就没有该工具，读任务统一走 `taskList`。Phase 2 补 `writeTaskUpdate` 的理由见 ADR-0090 D4（执行器要能修订目标任务的标题 / 优先级）。
   - **实施期修正（2026-11-22 第二轮）**：判据 DSL 上线后，白名单**再去掉 `proposeTaskComplete`**，终态四项（`timeNow` / `taskList` / `writeTask` / `writeTaskUpdate`）。理由见 ADR-0090 D4：执行器是 cron 驱动的后端执行计划，没有实时在场的人，判据不成立时本轮不闭环即可，不开人工确认工单。该工具仍留在对话全量工具集里。
   - **实施期修正（2026-11-22 第三轮）**：白名单四项不变，但 `writeTaskUpdate` 的**可写面收窄到 `title` / `priority`**——`description`（清单）与 `due_at` 是判据的输入列，执行器能写它们就等于自证完成（实测 agent 会把明知做不了的清单项勾上）。判据输入归人，规则到点只负责收口。详见 ADR-0090 D4。
2. **D2 规则到点执行「已知」任务，1:1 认领起步**：`executor` 规则通过 `pi_rule.ext1`（JSON）指向一条**已存在**的目标任务（Phase 1）。规则↔任务现状**无外键、无关联字段**，这是缺口；Phase 1 用 1:1 认领最简形态补上，Phase 2 再扩展为「按模板自动建任务」（`ext1.template`）。
3. **D3 完成分两级，Phase 1 诚实降级为 HITL**：用户选 (b)「明确可机检的条件」。但 Phase 1 **先不做判据 DSL**——若现在就上，唯一能快速落地的是「AI 自评完成」，那是伪 (b)（模型主观判断，会误判，假闭环比不自动化更糟）。故 Phase 1 交付的是**人确认（HITL）**：执行器干完活 → `propose` 任务完成 → 写 `pi_pending_action` → 人在待确认页确认才真正标 done。真正的机器判据（`{type:"subtasksAllDone"}` 等确定性纯函数）留给 Phase 2 单独审。**这个降级是刻意的、写进本文档待审，不掩盖。** Phase 2 判据 DSL 上线后 D3 的 HITL 降级被替换：执行器按判据闭环，判据不成立就本轮不闭环（ADR-0090 D4 实施期修正）。**实施期修正（2026-11-22 第四轮）**：既然 `checklistComplete` 的输入列归人、闭环要人勾清单，日常性任务等于还得人每天点两下，于是 ADR-0090 D1 补 `runSucceeded`（本轮跑成功即完成）并设为执行器缺省判据——D3 要的「明确可机检的条件」到这里才真正对日常性任务成立。
4. **D4 `auto_completable` 开关 + pending_action 泛化到第二种 tool**：
   - `pi_task.ext2` = `auto_completable` 开关，**缺省 = 不允许**自动标 done。不是所有任务都该被系统闭环，给显式开关。
   - `pi_pending_action` 现在 `tool` 硬绑 `PI_RULE_ACTION_TOOL`（只服务 `proposeRuleChange`，目标表 `pi_rule`）。D4 把它**泛化**：新增 `PI_TASK_COMPLETE_TOOL`，`target_id` 指向 `pi_task.id`，`confirm` 分支按 `tool` 路由到「标任务 done」。复用既有 propose/confirm/互斥/版本守卫/TTL/审计四镜像全套，不新建并行机制。
5. **D5 审计留痕区分来源**：任务被自动闭环时，`prepareActionLog` 的 `source` 标 `rule`（区别于人手的 `user`）——可追溯「这条 done 是规则提议、人确认的」，满足「自动化来源可追溯」。
6. **D6 任务 done 后退出自动化视野，规则游标随之收敛**：executor 规则到点触发时，`fireRule` **开头先查目标任务状态**——若已 `done` 则本轮 **skip**（不跑 agent、不写 run，`next_run_at` 照常推进保持心跳）。这是把原始痛点（done 之前天天重复报/重复跑）在执行器侧根治的关键：done 任务**既不进 digest（`listDigestTasks` 已只取 todo/in_progress）、也不再被执行器碰**，自动化视野自然收敛。Phase 1 不自动关规则（`enabled` 保持，避免误关用户想复用的执行器）；用户若本意是一次性做完，可在任务 done 后手动停用规则。

## 不做的事（边界）

- **不给 `agent_prompt` 接工具**：它是未知域，保持只读出文本（D1）。
- **Phase 1 不做「AI 自评自动标 done」**：那是伪 (b)，假闭环风险（D3）。
- **Phase 1 不做「规则自动建任务」**：那是 Phase 2（用户要求包含，但与执行器闭环分两期，见 plan 分期交付）。
- **不加新权限码 / 新页面**：执行器是规则页既有资源的新写入方，沿用 `pi-rules:manage` / `pi-tasks:manage`；待确认页已存在，只多显示一种 action 类型。

## 后果

- **正面**：Pi 自动化从「提醒器」升级为「执行器」，已知任务可被规则到点执行并闭环，摘要不再反复报同一件没标 done 的事；写库风险由工具白名单 + `auto_completable` 开关把住；审计可追溯来源。
- **代价**：执行器跑真工具循环 = 每次 cron 命中是一次多步 agent run（有上游 AI 调用成本 + D1 子请求），需在 `scanDueRules` 沿用既有单轮预算（`PI_RULE_AGENT_PROMPT_PER_TICK` 同类上限）防突发；`pi_pending_action` 泛化增加一条分支复杂度（Phase 2 后执行器不再产生该类型的行）。
- **风险**：无人监督 agent 写库，即使有工具白名单 + `auto_completable` 开关 + 判据 DSL，仍需判据设计严谨（判据不严会假闭环）。Phase 2 判据 DSL 已**单独出方案再审**（ADR-0090），未随本 ADR 一次到位。
