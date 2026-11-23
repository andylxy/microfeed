# ADR-0091: Pi 执行器收口规则简化为「跑完一轮即完成」，废除判据 DSL 与自动完成安全闸

ADR-0090 给执行器建了一套**确定性判据 DSL**（`manual` / `runSucceeded` / `duePassed` / `checklistComplete` 四态）+ **任务级 `auto_completable` 安全总闸** + **预判/后判双通道**，用来回答「凭什么算干完了、谁有资格把任务标 done」。这套机器跑通之后，用户复盘认为它**过度设计**：执行器收口本来只需要最初的那一步——**到点跑 → 跑完 → 目标任务标完成**。判据下拉、安全闸、预判/后判两套通道全是这一步之上堆出来的复杂度，认知负担远超收益。本决策把执行器收口压回这一步，整体删除判据 DSL、`autoCompletable` 与双通道判定。

参照系是 talorys（`github.com/rociiu/talorys`，自托管个人 AI agent，TypeScript / MIT）的自动化模型：它的 automation 与 task 是**完全解耦**的两个实体——automation 到点跑一次、产出一份通知（进通知中心 + 可选 push），**从不创建、修改或关闭任何 task**；定时 AI 例程只持**只读工具集 + 一个 notify 工具**，物理上无法动 task；它**没有「完成判据」**这个概念，automation 自己的 `completed` 状态只表示「一次性调度到头了、不再排下一次」，recurring 永不 completed；「一件事做没做完」始终是人的判断。talorys 之所以不绕，正因为它压根不让自动化去关闭任务，于是判据机器它一件都不需要。

- 状态：Accepted（2026-11-22 用户拍板「参考 talorys、不要闭门自行发挥」，并在 A / B 两个方案里选 A——回归最初那一步）
- 关联：ADR-0089（执行器 Phase 1，本决策撤掉它的判据 / HITL 演进线）、ADR-0090（判据 DSL，**被本决策 Superseded**）、ADR-0084（任务三态）
- 依据：用户 2026-11-22 对话——「当前自动的逻辑，你太绕了……你参考 talorys 关于自动化、关系逻辑是怎么处理，你不要闭门自行发挥」；「最初的方案，是要求在执行完成后就把该任务修改为完成状态，但是你把方案搞得太复杂」

## 决策

### D1 执行器收口只有一条规则：本轮跑成功即标完成

`fireRule` 的 executor 分支（`src/server/pi/scheduling.ts`）压成：

1. 目标解析（claim 取绑定任务 / template 取本期建复用的任务），走既有 G1-a 闸门——目标不存在或已 done 则 skip（不跑 agent、不写 run、游标照推）；
2. 跑 agent（工具白名单：`taskList` / `writeTask` / `writeTaskUpdate` / `writeTaskComplete` / `timeNow`）；
3. 能走到这一步就说明**本轮没抛异常** → `completeTaskByRule` 把目标任务标 done。

没有判据、没有安全闸、没有预判/后判两套通道。收口证据就是「本轮执行成功」这条系统事实——模型伪造不了（抛异常 / 超时走 failed 路径、不标 done），也不需要任何人参与。`completeTaskByRule`（`src/server/pi/executor-task.ts`）本身不动：幂等（`completed_at IS NULL`）、审计 `source='rule'`、同批取消该任务未决的完成提议，这些都保留。

**标完成双保险**：白名单含 `writeTaskComplete`，AI 干完活可主动把目标任务标 done（审计 `source='agent'`）；它没调时由步骤 3 的 `completeTaskByRule` 兜底。两条路都靠 `completed_at IS NULL` 幂等，重复标不重复写审计。这样 AI 有明确的标完成工具可用（用户要求「AI 没能力就建工具」），同时系统事实这条收口底线不丢。

### D2 删除判据 DSL 与 `autoCompletable`

- 删 `PiCompletionCriteria` 联合类型、`piCompletionCriteriaSchema` / `piExecutorCompletionCriteriaSchema`、`PI_EXECUTOR_CRITERIA_TYPES`、`PI_DEFAULT_EXECUTOR_CRITERIA`、评估器 `evaluateCompletionCriteria`（整个 `src/shared/PiCompletionCriteria.ts` 文件）。
- 删 `PiRule.completionCriteria`、`PiTask.autoCompletable`、`PiTaskTemplate.autoCompletable` 及其 schema 字段、store 层的 parse / serialize、建规则/建任务的缺省写入。
- 删 UI：规则表单的判据下拉、模板的「允许自动完成」勾选、任务列表的自动完成开关与角标。
- **保留**模板建任务的纯助手（幂等键 `computeIdempotencyKey` / `computePeriodKey`、标题占位 `renderTemplateTitle`、截止换算 `computeTemplateDueAt`），迁到 `src/shared/PiTaskTemplate.ts`——这些与判据无关，是「按模板建任务」的固有逻辑。
- **保留** `writeTaskUpdate` 只开放 `title` / `priority`：说明（`description`）与截止时间（`due_at`）是任务的内容字段，归人维护，执行器只推进标题/优先级/拆新任务。这条边界与判据无关，独立成立。

### D3 数据迁移：退役 ext2 语义，清空存量值

`migrations/0215_data_retire_executor_criteria_and_autocomplete.sql`：清空 `pi_rule.ext2`（原判据 JSON）与 `pi_task.ext2`（原自动完成开关）的存量值，列本身保留（0205 预留的 ext 列，无 DDL）。理由：两列的代码读写路径已全部移除，留值只是僵尸数据——排查时看到 `ext2='1'` 会误以为还有一道闸在生效，反而误导。

## 后果

**正面**

- 执行器收口的心智模型回到一句话：到点跑 → 跑完 → 标完成。删掉了判据下拉、安全闸、预判/后判三块认知负担。
- 日常性任务（每天/每周做同一件事）零人工闭环，且不需要人在模板上先开 `autoCompletable`——建规则即生效。
- 与 talorys 的设计哲学一致：确定性的事不绕远路，收口证据是系统事实（本轮跑成功），不由模型自评、不靠人点头。

**代价**

- 撤掉了 ADR-0090 整条判据线（四态判据 + 预判/后判 + 安全闸）。已实现并提交的能力被回退，ADR-0090 标记为 Superseded。
- `duePassed`（到期即办结、不烧 AI）与 `checklistComplete`（人逐项验收）这两种**确定性收口**随之消失。当前没有任务需要它们（库内执行器规则的判据分布无这两种的真实依赖场景），若将来要，再按需单独立项，不预先留在代码里。

**风险 / 已知取舍**

- 「跑完即完成」只证明**这一轮跑成功了**，不判断 agent 干了多少活：一轮里 agent 可能只拆了个新任务、什么都没推进，任务照样按本轮成功收口。缓解手段是把规则 `message` / 模板说明写具体。没有引入「本轮至少一笔成功写入」这类变体——那会激励模型为过关而乱写。
