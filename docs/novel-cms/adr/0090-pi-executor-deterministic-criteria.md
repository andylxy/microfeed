# ADR-0090: Pi 执行器 Phase 2——模板建任务、确定性判据 DSL 与自动闭环

ADR-0089 落地了 `executor` 规则（Phase 1）：规则到点认领**一条已存在任务**，挂工具白名单跑真工具循环，干完活只能 `proposeTaskComplete` 提议完成、等人确认——因为当时刻意没有引入判据 DSL（`{type:"manual"}` 是唯一取值），避免一步到位做出「AI 自评完成」这种伪 (b)。本决策补上 Phase 2 的三块：**规则按模板自动建任务**、**确定性判据 DSL**、**判据成立且任务允许时真正自动标 done**；顺带补 Phase 1 遗留的任务级 `auto_completable` 编辑入口。判据上线后 Phase 1 的 HITL 兜底被撤掉：执行器不再持有提议工具，判据不成立就本轮不闭环（D4 实施期修正）；执行器的写面也不含判据的输入列（D4 第三轮修正：`writeTaskUpdate` 只开放 `title` / `priority`），并补了 `runSucceeded` 判据把日常性任务的闭环彻底交还系统（D1 / D4 第五轮修正）。

- 状态：Superseded by ADR-0091（2026-11-22 用户复盘认为判据 DSL + 安全闸 + 双通道过度设计，执行器收口简化为「跑完一轮即完成」，判据与 `autoCompletable` 整体废除。本文档保留作为设计历史，不再反映当前实现）
- 原状态：Accepted（2026-11-22 用户拍板：判据取三种取值、执行器只接受其中两种可机检的 / 幂等键落 `ext3` + 唯一索引 / 预判成立即跳过 agent；Phase 2 已实现。同日三轮实施期修正：撤掉执行器的 HITL 提议、`writeTaskUpdate` 收窄到 `title` / `priority`、新增 `runSucceeded` 并设为缺省——日常性任务不再需要人勾清单）
- 关联：ADR-0089（执行器 Phase 1，本决策是它的第二期）、ADR-0084（任务三态 `todo/in_progress/done`）、ADR-0088（时间格式两域，判据比较必须走 `toInstant`）、ADR-0077（`pi_*` 全 `T19`）、ADR-0080（删除即物理删 + 审计四镜像）
- 依据：ADR-0089 的 D3 明确「真正的机器判据（`{type:"subtasksAllDone"}` 等确定性纯函数）留给 Phase 2 单独审」；本轮实现前先核对 `pi_task` 真实字段（`migrations/0205_schema_pi_tasks_rules.sql:33`），确认**无子任务/父子关系字段**，故 D1 的判据集合按真实字段重定。

## 决策

### D1 判据 DSL 只收「确定性判据」，四条取值（第五轮新增 `runSucceeded`）

`PiCompletionCriteria`（`src/shared/Pi.ts:267`）从单值 `{type:"manual"}` 扩为判别联合，**每条都不让模型自己评判**：

| 判据 | 成立条件 | 依据 |
|---|---|---|
| `{type:"manual"}` | **恒不成立**（Phase 1 靠它走 HITL 人确认；Phase 2 后执行器已不接受该值，只剩历史规则） | — |
| `{type:"runSucceeded"}` | **本轮正常结束**（跑到后判 = 没抛异常，最终 run 记 ok）——日常性任务的默认值 | 本轮执行结局（`fireRule` 传入） |
| `{type:"duePassed"}` | `task.dueAt` 非空 **且** `toInstant(now) >= toInstant(dueAt)` | `pi_task.due_at` |
| `{type:"checklistComplete"}` | `description` 中至少 1 个 Markdown 复选框（`- [ ]` / `- [x]`）**且全部已勾选** | `pi_task.description` |

评估器 `evaluateCompletionCriteria(criteria, task, now, run?)` 落 `src/shared/PiCompletionCriteria.ts`（**shared 层**，server 判定与 client 预览共用同一份逻辑，禁两处维护），返回 `{satisfied, reason}`，`reason` 进 `run.result` 可追溯「为什么自动完成 / 为什么不」。第四个参数 `run` 是本轮执行结果，只有 `runSucceeded` 读它：预判阶段不传（判据不成立，规则必然进 agent 分支），后判阶段传 `{status:"ok"}`。

**为什么需要 `runSucceeded`**（第五轮修正）：`checklistComplete` 的输入列 `description` 归人维护（见 D4 第三轮修正），所以它的闭环**必然要人把清单勾完**——对日常性任务（每天/每周到点做同一件事）来说，这和刚撤掉的 HITL 确认是同一个东西：人每天都得回来点几下，自动化只省了「点确认」这一步的表单。`runSucceeded` 把完成证据换成本轮执行记录这条**系统事实**：模型伪造不了（抛异常/超时走 failed 路径），也不需要任何人参与。日常性任务的正确形态因此变成「模板建任务 + `autoCompletable=true` + `runSucceeded`」：到点跑一轮 → 自动 done → 下一期由幂等键建新任务，全链路零人工。

**为什么不是 `subtasksAllDone`**：ADR-0089 的 D3 把它当候选举例，但 `pi_task` 表无 `parent_task_id` / `subtask` 任何字段（0205 建表只有 `id/owner_user_id/title/description/status/priority/due_at/project_key/completed_at/created_at/updated_at/deleted_at/ext1~ext10`）。凭空造一个「子任务」概念会给任务模型引入父子树，超出本决策范围，且与「一期只做确定性判据」的克制目标相悖。故本决策不含该判据。

**`checklistComplete` 的 fail-closed 语义**：`description` 里**没有**任何复选框时判据**不成立**（而非「空清单算全勾」）。理由：判据是「自动写库」的开关，缺省必须失败，否则一条随便写的任务会在规则到点被静默标 done。用户想用它，就必须真按格式把清单写进 `description`。它现在的定位是「人自己逐项验收」：人勾完 → 系统收口，省掉「再点一次完成」，不再是执行器的默认路径。

### D2 幂等键落 `pi_task.ext3` + 全量唯一索引，而非 ext1 内嵌 JSON

ADR-0089 的 G3 草案写「`pi_task.ext1` 存 `{ruleId, idempotencyKey}`」。实现时改落 **`ext3`**，理由是可判定性：

- `ext1` 保持 Phase 1 语义（来源规则 id，纯字符串），零迁移、零解析分支；
- `ext3` 存幂等键纯字符串，建**全量唯一索引**做 DB 级硬幂等：
  `CREATE UNIQUE INDEX pi_task_idempotency ON pi_task (owner_user_id, ext3)`
- 若把幂等键塞进 `ext1` 的 JSON，唯一索引要写 `json_extract(ext1,'$.idempotencyKey')` 表达式索引，D1 上表达式索引 + WHERE 组合的行为需要额外验证，且解析要维护 Phase 1 纯字符串 → Phase 2 JSON 的双形态兼容。

**人手建任务的 `ext3` 写 `NULL`，不写空串**：SQLite 唯一索引不对 NULL 施加唯一约束，多条 NULL 可共存；写成空串则第二条人手建任务就撞 `UNIQUE constraint failed`。代码侧由 `serializeIdempotencyKey(null) → null` 保证，`parseIdempotencyKey` 把空串也当 NULL 读回。

**刻意不用部分索引**——初版草案写的是 `WHERE ext3 IS NOT NULL AND ext3 <> ''`，2026-11-22 用 `EXPLAIN QUERY PLAN` 实测（node:sqlite 内存库）：

| 索引形态 | `WHERE owner_user_id = ? AND ext3 = ?` 的 EQP |
|---|---|
| 部分索引（带 WHERE） | `SCAN pi_task`（**全表扫描，索引被跳过**） |
| 全量唯一索引 | `SEARCH pi_task USING INDEX pi_task_idempotency (owner_user_id=? AND ext3=?)` |

原因：绑定参数无法让 SQLite 在编译期证明「查询条件蕴含索引谓词」，带 WHERE 的部分索引用不上。全量索引 + NULL 语义既拿到索引查找，又满足「多条无幂等键任务共存」。

DB 级唯一索引比「应用层先查再插」强一档：后者在并发 cron（多实例/重放）下有竞态窗口，前者由 SQLite 直接拒重复写。重复插入命中唯一约束 → **抛错并记 `failed`**，不做 upsert、不静默吞（项目 fast-fail 红线）。

### D3 关联模型 `ext1` 双形态，向后兼容 Phase 1

`pi_rule.ext1` 从 `{taskId}` 扩为判别联合：

```ts
type PiExecutorTarget =
  | {mode: "claim"; taskId: string}                  // Phase 1 存量形态，解析时 taskId 存在即认作 claim
  | {mode: "template"; template: PiTaskTemplate};    // Phase 2 新增
```

兼容规则：解析时**有 `taskId` 即 claim**（老数据无需写 `mode`），有 `template` 即 template，都没有 → `null`（走 G1-a 闸门 skip）。不回写老数据、不要求用户重建规则。

`PiTaskTemplate` 字段（全部落模板 JSON，不新增列）：

| 字段 | 必填 | 语义 |
|---|---|---|
| `title` | 是 | 任务标题，支持 `{{date}}`（当天 `YYYY-MM-DD`）占位替换 |
| `description` | 否 | 补充说明 |
| `priority` | 否 | 缺省 `low` |
| `projectKey` | 否 | 缺省空串 |
| `dueInDays` | 否 | 相对当天 UTC 的天数偏移（0 = 今天，7 = 一周后），缺省无截止 |
| `period` | 是 | `once` / `daily` / `weekly` / `monthly`——决定幂等键的周期粒度 |
| `autoCompletable` | 是 | **显式表态**（G4），缺省拒绝建模板；建出的任务 `pi_task.ext2` 继承它 |

幂等键算法（`periodKey`，用 `toDayKey` 保证与时间红线一致）：`${ruleId}:${periodKey}`，其中
- `once` → `once`
- `daily` → `YYYY-MM-DD`
- `weekly` → `YYYY-Www`（ISO 周）
- `monthly` → `YYYY-MM`

同一规则同一周期**只会有一条任务**（受 D2 唯一索引硬保证）。

### D4 判据评估双通道，`manual` 永不自动满足

执行器到点的判定顺序（`fireRule` 的 executor 分支）：

```
1. 取目标：claim → getTask(taskId)；template → ensureTemplateTask（幂等建/复用）
2. G1-a 闸门：目标不存在或已 done → skip（推游标，不写 run）
3. 预判：autoCompletable && evaluate(criteria, task, now).satisfied
        → 成立就【直接标 done，不跑 agent】（省一次 AI 调用 + 语义正确：
          duePassed 这类判据与 agent 干什么毫无关系）
        → runSucceeded 在预判阶段恒不成立（本轮的运行结果还不存在），规则必然走到第 4 步
4. 预判不成立 → 跑 executorRunner（工具循环，agent 干活）
5. 后判：再评估一次，本轮执行结果一并传入
        （runSucceeded 据此成立；其余判据只兜「人恰好在这一轮窗口里把清单勾完」）
        → 成立则自动标 done；仍不成立 → 本轮不自动闭环，也不生成待确认提议
```

**判据是唯一出口，判据不成立就本轮不闭环**（实施期修正，2026-11-22）：执行器是 cron 驱动的后端执行计划，没有实时在场的人；任务本身（标题、清单项、截止时间）已经是人预先确认过的意图载体，再叠一层「完成确认」只是把自动化变回人工队列。因此第 5 步仍不成立时，代码只把 agent 的产出写进 `run.result`，并明写「本轮未标完成，等下一轮判据成立再闭环」，**不产生任何 `pi_pending_action`**。

**后判通道在第三轮修正后只剩极窄的翻盘窗口**（2026-11-22）：执行器改不动 `description` / `due_at`，agent 干完活不会让判据成立；对 `checklistComplete` 来说，后判保留的唯一价值是「人恰好在这一轮执行窗口里勾完清单」。留着它的成本是一次点查，删掉则要在「人勾选」与「cron 到点」的时序上另做论证，故保留并如实记下它不常生效。**第五轮新增的 `runSucceeded` 让后判重新成为主干**：它的证据就是本轮运行结果，只有跑到第 5 步才存在。

**第五轮修正（2026-11-22）：日常性任务不该等人勾清单。** 用户质问「已经确认过的日常性任务，为什么还要人把两项勾成」——这句话暴露了第四轮修正留下的空洞：把 `description` 划归人之后，`checklistComplete` 的闭环路径只剩「人勾清单」，对每天重复的例行任务而言，这跟被撤掉的 HITL 确认没有实质区别（人每天都要回来点几下，只是把「点确认」换成了「点勾选」）。补法是新增 `runSucceeded` 判据，并把执行器缺省判据从 `duePassed` 改成它：

| 判据 | 谁来推动闭环 | 适用 |
|---|---|---|
| `runSucceeded`（默认） | 系统（本轮跑成功即完成） | 日常性 / 例行任务：模板建任务 + `autoCompletable=true`，零人工 |
| `duePassed` | 系统（到期即完成） | 「到期即视为办结」的存量任务，不消耗 AI |
| `checklistComplete` | 人勾清单后系统收口 | 人自己逐项验收的任务，省掉「再点一次完成」 |
| `manual` | 无 | 只剩历史规则，执行器 schema 已拒 |

**执行器工具白名单四项**（`src/server/pi/tools.ts`，名单真源 `PI_EXECUTOR_TOOL_NAMES`）：`timeNow` / `taskList` / `writeTask` / `writeTaskUpdate`。

- 加 `writeTaskUpdate` 的理由：`writeTask` 只 INSERT，**没有任何工具能改一条已存在任务的内容**，执行器只能新建一堆新任务、动不了目标本身，连「把目标的标题改准、优先级调对」都做不到。该工具**只开放 `title` / `priority`**，**不给 `status`**，且带 `status <> 'done'` 守卫 + `updated_at = ?` 审计 guard。
- **实施期修正（2026-11-22 第三轮）：`writeTaskUpdate` 不再开放 `description` 与 `dueAt`**。这两列正是两条判据的输入（`duePassed` 比 `due_at`、`checklistComplete` 数 `description` 里的复选框），能写它们就等于能让判据自己成立——真机实测里 agent 明知某项依赖外部回函拿不到，仍把 `[ ]` 勾成 `[x]`；撤掉 HITL 之后没有任何人再复核这一笔。判据输入归人：清单在任务页由人勾、截止由人设，规则到点只负责按判据收口。代价是执行器不再能替人补清单或调截止，能做的只剩拆新任务与修订标题 / 优先级。
- **实施期修正（2026-11-22）去掉 `proposeTaskComplete`**：初版白名单是五项（多一个提议工具），前提是「执行器干不完时开一张人工确认工单」。判据 DSL 上线后这条前提不再成立——判据能机检就不需要人点头，判据不能机检则执行器压根不该接这条规则。故执行器既不持有标 done 的工具，也不持有提议完成的工具；`proposeTaskComplete` 保留在全量工具集（对话场景，21 个工具，`PI_TOOL_NAMES`）。

白名单只有执行器用，`writeTaskUpdate` 不进对话全量集：人改任务内容走后台任务页，不需要助手代劳。

**`manual` 已从执行器判据中移除**（`piExecutorCompletionCriteriaSchema` 只接受 `runSucceeded` / `duePassed` / `checklistComplete`，创建与更新在 schema 层即 400）：留一个永远等不到人的判据，只会让规则看着正常、实际永不收口。执行器的安全核心随之变为「没有可机检判据就不会自动闭环」，而不依赖任何人工兜底路径。

### D5 自动标 done 走 `source='rule'` 审计，与人工确认分流

Phase 2 的自动闭环不复用 `confirmTaskComplete` 的 `source='user'`（那是「人点头」的语义）。新增 `completeTaskByRule`，形状对齐 `confirmTaskComplete`（`src/server/pi/pending-actions.ts:523`）：

- 单 `db.batch`：`UPDATE pi_task SET status='done', completed_at=?, updated_at=? WHERE ... AND completed_at IS NULL`（幂等，不覆盖首次完成时间）+ 审计 `prepareActionLog({source:'rule', flag:'normal'})` + `prepareUsage`；
- `beforeJson`/`afterJson` 与人工路径同构，可回滚（ADR-0080 四镜像）。

这样「这条 done 是谁造成的」在审计里可区分：`rule` = 判据自动、`user` = 人确认、`agent` = 对话里 agent 直接写。

### D6 任务级 `auto_completable` 提供编辑入口（补 Phase 1 遗留）

Phase 1 里 `sourceRuleId` / `autoCompletable` 只有 `store.createTask` 的签名与测试在用，**生产代码无任何写入方**（`writeTaskTool` 的 INSERT 不写 `ext1`/`ext2`，`updateTask` 也不写）。Phase 2 补：

- `piTaskUpdateSchema` 加 `autoCompletable?: boolean`；
- `store.updateTask` 支持写 `ext2`（不动 `ext1` 来源，来源是事实记录，不给用户改）；
- 任务列表行加开关，仅在人可编辑的范围内切换。

安全问题由 D1/D4 兜底：只开开关而判据不成立，任务不会被标 done。

## 不做的事（边界）

- **不做 AI 自评判据**：任何「让模型判断是否完成」的形态都不进 DSL（ADR-0089 D3 已定调，本决策延续）。
- **不引入子任务模型**：不加 `parent_task_id` / 子任务表，故无 `subtasksAllDone` 判据。
- **不支持模板里写表达式 / 脚本 / 正则**：模板是静态声明 + 两个周期占位符，不做可编程模板（避免无人监督跑用户代码）。
- **不改 `agent_prompt`**：仍是未知域只读出文本（ADR-0089 D1）。
- **不加新权限码 / 新页面**：沿用 `pi-rules:manage` / `pi-tasks:manage`；规则表单与任务列表是既有页面。

## 后果

- **正面**：Pi 自动化从「提醒器」真正升级为「执行器」；`runSucceeded` 让日常性任务全程零人工（模板建任务 → 到点跑一轮 → 自动 done → 下一期新任务），这才是「后端执行计划」该有的形态；`duePassed` 类任务零 AI 成本自动闭环；`checklistComplete` 给人自己验收的任务省掉一次「点完成」；模板建任务解决「每次都手工建同样的任务」；审计区分自动/人工来源。
- **代价**：`pi_task` 多一条唯一索引（写路径多一次索引维护）；判据四种形态（另留 `manual` 兼容历史规则）及其前端选择器；模板表单比 Phase 1 的「选一条任务」复杂；`runSucceeded` 生效的规则每次都真跑一轮 agent（无法预判跳过），一轮 AI 成本换掉一个人工动作。
- **风险**：`runSucceeded` 只证明「这一轮跑成功了」，不判断这一轮干了多少活——规则文案写得太空时，agent 可能只读一遍任务、什么都没改，任务照样被标完成（真机复现：模板描述只写「例行事项 A/B」，agent 反问「具体要推进什么」，任务仍按 `run:ok` 收口）。这是刻意的取舍：判据读系统事实、模型伪造不了，代价是要求规则的 `message` 与模板说明写清「这一轮具体要做什么」。若要更严，可另加「本轮至少有一笔成功写入」的判据变体，但那会激励模型为过关而乱写，暂不做。`checklistComplete` 依赖用户按 Markdown 格式写 `description`，格式写错 → 判据恒不成立 → 该任务永不自动闭环（fail-closed，方向安全但可能让人困惑，需在表单加提示文案）；`duePassed` 语义是「到期即算完成」，对「到期仍需人工验工」的任务是错的语义，故选它必须由用户显式选择。执行器判据缺省为 `runSucceeded`（`manual` 已不可选）。
