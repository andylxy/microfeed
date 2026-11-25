---
title: Pi agent 开发手册
description: 后台 Pi agent 能力开发的唯一权威手册——架构参考、加工具/扩展的操作步骤、必须遵守的开发规范，三合一。基于 @earendil-works/pi-durable 官方扩展模型 + 本仓 2026-11-25 源码核对。
---

本文是 `docs/pi/index.md` 的**开发手册分册**，也是 Pi agent 能力开发的**唯一权威来源**。

**行号核对于 2026-11-25。行号会漂移，以函数名 / 常量名为稳定锚点。**

## 目录

- [第一篇 总览](#第一篇-总览)
- [第二篇 架构参考](#第二篇-架构参考)
  - [2.1 工具与扩展](#21-工具与扩展)
  - [2.2 模型装配与四条消费路径](#22-模型装配与四条消费路径)
  - [2.3 三段提示词](#23-三段提示词)
- [第三篇 操作：加工具与扩展](#第三篇-操作加工具与扩展)
- [第四篇 开发规范（RED LINE）](#第四篇-开发规范red-line)
- [第五篇 工作流门禁与自检清单](#第五篇-工作流门禁与自检清单)
- [附：易混淆口径速查](#附易混淆口径速查)

---

## 第一篇 总览

Pi 是后台内的独立模块（`/[adminPath]/pi`），用 Pi agent 承载对话、记忆、任务、笔记、定时提醒。底层是 `@earendil-works/pi-durable`（`~1.5.0`）+ `pi-ai` / `pi-schema` / `chord` + `agents@0.33.0`（`package.json:67-70,76`）。

四层结构：

```mermaid
flowchart TD
    A["① 入口层<br/>/[adminPath]/ajax/pi/*<br/>48 handler + 两枚权限码"]
    B["② 会话装配层<br/>PiAssistant（Durable Object）<br/>claimOwner + PiHarness + registry"]
    C["③ 能力层<br/>tools/ 每工具一文件<br/>1 扩展 + 22 工具 + pi-system section"]
    D["④ 模型层<br/>providers.ts + ai-transport.ts<br/>buildModels + callWithFallback"]
    E["cron 旁路：agent_prompt / executor"]
    A --> B --> C --> D
    E --> D
```

| 层      | 载体                                 | 关键事实                                                                                                                                                     |
| ------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ① 入口   | `src/pages/[adminPath]/ajax/pi/**` | 48 个 handler，各自 `requireRbac`；`content:pi:read` 看、`content:pi:manage` 写，`super_admin` 靠 `*` 放行                                                           |
| ② 会话装配 | `PiAssistant.ts:40`（DO）            | `claimOwner()` 固化账号闭包；`Lifecycle.install` → `use(PiHarness)`；harness 工厂 `:74-85` 建 registry、装工具、装配模型、`Harness.open`；`maxTurns=12`；transcript 在 DO SQLite |
| ③ 能力   | `tools/`（每工具一文件）                   | 1 个扩展 `pi.tools`；22 个唯一工具；1 段 prompt section；执行器另有 5 工具白名单                                                                                               |
| ④ 模型   | `providers.ts` + `ai-transport.ts` | Workers AI 第 1 顺位 + 第三方 priority 升序；坏行跳过；失败切换后聚合 502                                                                                                     |

**四类运行路径**：① 对话（DO，完整 Harness，21 工具）② `agent_prompt`（cron，一次裸调用，0 工具）③ `executor`（cron，5 工具循环）④ `digest`（cron，聚合不调 AI）。② ③ 走独立 cron 路径，不能从对话界面切过去。

**本手册怎么用**：

- 想理解它怎么跑 → 读第二篇。
- 要加一个工具 / 扩展 → 读第三篇（操作步骤），边做边对照第四篇（规范红线）。
- 提交前 → 过第五篇自检清单。
- 数量口径拿不准 → 查文末「易混淆口径速查」。

---

## 第二篇 架构参考

### 2.1 工具与扩展

#### 目录结构（每工具一文件）

工具实现拆在 `src/server/pi/tools/` 子目录。`tools.ts` 本身退成纯 re-export barrel（19 行），保持 3 个调用方 import 路径不变。

```
src/server/pi/
├── tools.ts                 barrel：仅 re-export 5 值符号 + PiToolContext type
└── tools/
    ├── shared.ts            共享辅助 + PiToolContext（唯一底层依赖）
    ├── registry.ts          两份名单 + SYSTEM_PROMPT + 聚合器 + 两个装配器
    ├── catalog/             7 文件：search-books / get-book / list-chapters / get-receipt / get-fang / get-fang-body / get-yao
    ├── memory/              7 文件：fact-search / fact-get / note-search / note-get / write-fact / write-fact-correct / write-note
    ├── task/                5 文件：task-list / rule-list / write-task / write-task-complete / write-task-update
    ├── proposal/            2 文件：propose-rule-change / propose-task-complete
    └── time/now.ts          1 文件：timeNow（唯一不接 context 的工具）
```

22 个工具文件 ↔ 22 个唯一工具名（`PI_TOOL_NAMES` 21 ∪ `PI_EXECUTOR_TOOL_NAMES` 5，去重 4 个重合 = 22）一一对应。每个工具文件导出一个 `xxxTool(context)` builder（`timeNowTool()` 例外）。文件之间禁止互相 import，依赖只指向 `shared.ts`、`@/shared/*`、npm 包与少数 sibling（详见第四篇规范 2.2）。

#### 扩展模型（官方 pi-durable）

`pi-durable` 的 `Extension` 有 `tools` / `sections` / `hooks` / `wraps` / `tasks` 五个扩展位，本仓只用前两个：

| 扩展位                         | 本仓内容                                            | 位置                          |
| --------------------------- | ----------------------------------------------- | --------------------------- |
| `tools`                     | 对话 21 个（14 只读 + 5 自动写 + 2 提议）                   | `tools/registry.ts:167-184` |
| `sections`                  | 1 段 `section("pi-system", () => SYSTEM_PROMPT)` | `tools/registry.ts:185`     |
| `hooks` / `wraps` / `tasks` | 未使用                                             | —                           |

- 扩展名 `PI_TOOL_EXTENSION = "pi.tools"`（`tools/registry.ts:47`），registry 内唯一；`HarnessSettings.extensions` 缺省时「已安装即选中」。
- **section key 不能带点号**（`pi.system` 会抛错，历史踩坑，故用 `pi-system`）。
- 官方契约：system prompt 每次请求前由各扩展的 sections 重建，改 section 内容下一次请求即生效，无需迁移；会话只存扩展名（非 registry 内容）。

#### 22 工具分类

| 类别  | 数量 | `replay` | 语义                                           | 工具名                                                                                                |
| --- | -- | -------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 只读  | 14 | `"safe"` | 只查不写，崩溃重跑安全                                  | `timeNow`、`catalog*`(7)、`factSearch/Get`、`noteSearch/Get`、`taskList`、`ruleList`                    |
| 自动写 | 6  | 不标       | 业务写 + 审计 + 用量塞进同一 `db.batch`                 | `writeFact`、`writeFactCorrect`、`writeNote`、`writeTask`、`writeTaskComplete`、`writeTaskUpdate`（仅执行器） |
| 提议  | 2  | 不标       | 不立即生效，走 `pi_pending_action`，人工确认后生效，TTL 14 天 | `proposeRuleChange`、`proposeTaskComplete`                                                          |

14 + 6 + 2 = 22。注意 `writeTaskUpdate` 是第 6 个自动写工具但**只在执行器白名单**，不进对话 21 工具集——所以对话集口径是「14 只读 + 5 自动写 + 2 提议 = 21」。**全系统 6 个自动写，对话集 5 个，别混用。**

#### 执行器白名单（另一条装配）

`executorToolset(context)`（`tools/registry.ts:144-152`）返回 5 个工具：`timeNow`、`taskList`、`writeTask`、`writeTaskUpdate`、`writeTaskComplete`。它**不进 registry**，由 `providers.ts:482` 的 `createExecutorRunner` 直接取用，走手写 toolCall 循环；复用同一批 builder，但 `execute` 只能用 `args`（`api`/`context` 传桩）。

越权工具（`writeFact` / `writeNote` / `proposeRuleChange` / `proposeTaskComplete` / `catalog*` / `factSearch` / `noteSearch`）刻意不给——cron 无人监督跑，最小权限。

#### 账号隔离

`ownerUserId` 经 `PiAssistant.claimOwner()`（`:97-105`）固化进 `PiToolContext`（`shared.ts:40-44`）闭包，**21 个对话工具的参数 schema 里出现 0 次**，模型无法通过参数越权读写别的账号。`tests/unit/pi-tools-registry.test.ts:80-88` 逐工具断言这一点。

### 2.2 模型装配与四条消费路径

```mermaid
flowchart TD
    A["buildModels(db, env)<br/>providers.ts:161"]
    B["Workers AI 第 1 顺位<br/>binding 或 REST"]
    C["第三方 priority 升序<br/>坏行跳过"]
    D["MutableModels"]
    E["callWithFallback<br/>可切错误换下一家"]
    F1["① 对话 DO<br/>Harness.open + 21 工具"]
    F2["② agent_prompt<br/>一次 complete + 0 工具"]
    F3["③ executor<br/>toolCall 循环 + 5 工具"]
    F4["④ digest<br/>聚合，不调 AI"]
    A --> B --> D
    A --> C --> D
    D --> E --> F1
    E --> F2
    E --> F3
    D --> F4
```

**物理通道**（`ai-transport.ts:23-35`）：

| `PI_CLOUDFLARE_API_TOKEN` | `MICROFEED_CLOUDFLARE_ACCOUNT_ID` | 结果                       |
| ------------------------- | --------------------------------- | ------------------------ |
| 空                         | 任意                                | `binding`（`env.AI`），生产默认 |
| 非空                        | 非空                                | `REST`（公网 + Bearer）      |
| 非空                        | 空                                 | 抛 500，配置矛盾               |

不能同时传 binding 与 `{accountId, apiToken}` 两份 settings，否则 REST 永不生效。

**`buildModels`**（`providers.ts:161-197`）：① `createModels({credentials: createDbCredentialStore(db, env)})`，密钥从 D1 密文解出，不落明文；② 注册 Workers AI（固定第 1 顺位）；③ 读 `pi_ai_provider` 启用行，按 `priority ASC, id ASC`，按 `(base_url, model_id)` 去重；④ 坏行跳过不抛（`base_url` 非 https / key 密文缺失 / 密文不可解），fail-closed 边界是「不把空或坏 key 发给上游」。

**`callWithFallback`**（`providers.ts:340-391`）：

| 上游返回                     | 处理                                                 |
| ------------------------ | -------------------------------------------------- |
| 429 / 5xx / 超时（无 status） | 切下一家                                               |
| 400 / 401 / 403 及其它 4xx  | 立即抛，不切                                             |
| 其它 5xx（501 等）、未知错误       | 保守不切（可能已在别处扣费）                                     |
| 全部失败                     | 502 `errors.pi.allProvidersFailed`，reason 聚合每家失败信息 |

切换前把失败原因写进该 provider 行的 `last_error`。循环上限 = 启用 provider 数，不无限重试。

**四条消费路径**：

| 路径               | 入口                                                | 工具 | system prompt              | 备注                                                               |
| ---------------- | ------------------------------------------------- | -- | -------------------------- | ---------------------------------------------------------------- |
| ① 对话             | `PiAssistant.submitPrompt`（`:190-211`）            | 21 | `SYSTEM_PROMPT`（经 section） | 可会话内 `setModel`；自动偏好切第三方                                         |
| ② `agent_prompt` | `createAgentPromptRunner`（`providers.ts:397-420`） | 0  | 无                          | `rule.message` 作 user 消息；只输出 text block；摘要写 `pi_rule_run.result` |
| ③ `executor`     | `createExecutorRunner`（`:469-537`）                | 5  | `EXECUTOR_SYSTEM_PROMPT`   | 指令来自 `task.description`（ADR-0094），规则 message 不发给 AI；跑成功即标完成      |
| ④ `digest`       | cron 聚合                                           | —  | —                          | 不调 AI                                                            |

**配额**：Workers AI 免费 10,000 Neurons/天（UTC 00:00 重置），推理限速 300 rpm，`maxTurns=12`，提示词上限 `PI_PROMPT_MAX_LENGTH=8000` 字符。实际请求速率 0.1507 次/分 vs 300 rpm，余量 1,991 倍——配额先于限速成为瓶颈。21 工具的 schema token 数**未实测**（`docs/pi/deploy-verify.md` §4 标为缺数据）。

### 2.3 三段提示词

| # | 名称                       | 位置                         | 注入方式                                                             | 内容                                                    |
| - | ------------------------ | -------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------- |
| ① | `SYSTEM_PROMPT`          | `tools/registry.ts:86-100` | `section("pi-system", () => SYSTEM_PROMPT)` → registry → Harness | 22 工具清单、写库策略、提醒确认流程、中文短关键词检索、时间口径                     |
| ② | `EXECUTOR_SYSTEM_PROMPT` | `providers.ts:540-548`     | `models.complete({systemPrompt})`，手写循环                           | 任务域工具说明、最小权限、干活顺序（先 `taskList` 读状态）                   |
| ③ | 规则 message               | `providers.ts:397-420`     | 无 system prompt，直接作 user 消息                                      | `rule.message` 或 `rule.name`，2000 字符上限（存库约束），AI 输出无上限 |

**时间口径（① 中）**：涉及 `writeTask.dueAt`、`once` 提醒、理解「今天 / 明天 / 早上 8 点」都必须先调 `timeNow` 拿日期与时区偏移，不凭记忆猜；落库一律 UTC（`Asia/Shanghai` 本地时间减 8 小时）。

**多人格 agent（ADR-0096，已实现；ADR-0098 修订身份存储与默认）**：通过 `@earendil-works/pi-durable` 的 `Conversation.configure({instructions, modelTools})` 在同一会话内切换身份，数据不隔离、不清空；agent 预设全站共享、超管在 `pi/agents` 第 10 页配置，普通用户在 chat 页下拉选用。工具名必须先映射成 `ToolRegistration` 对象（SDK 的 `names()` 取 `item.name`，传字符串会得到 `[undefined]`），身份写 `pi_session` 的 5 个专用列（`agent_preset_id` / `agent_preset_name` / `agent_from_preset_id` / `agent_from_preset_name` / `agent_switched_at`），不写 transcript entry（避开 `state.ts` 的 409 快照守卫），`ext1`~`ext10` 保持备用。默认 agent 由全局默认指针决定（`pi_agent_preset.default_key = 'default'`，全量唯一索引）：有指针时新会话首条消息前套该预设，无指针时用共享底座 + 全量 21 工具；管理页把内置默认作为只读条目展示，可复制成预设再设为默认。共享底座 `SYSTEM_PROMPT` 不再写死工具名清单，避免与切换后的工具子集矛盾。

---

## 第三篇 操作：加工具与扩展

### 3.1 先纠正三个口径

| 常见误解                    | 事实（已核对源码）                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| 包名是 `@mariozechner/pi*` | 本仓是 `@earendil-works/chord` / `pi-ai` / `pi-durable` / `pi-schema`（均 `~1.5.0`）+ `agents@0.33.0` |
| 加工具要改包或 `yarn add` 新依赖  | 扩展点是包已导出的 `defineTool` / `defineExtension` / `section`，在**本仓源码**里定义并 `registry.install()`；不需要新包 |
| 对话 19 个工具、执行器 4 个       | 对话 **21** 个、执行器 **5** 个、唯一工具 **22** 个（见文末速查）                                                    |

### 3.2 两条链路

```mermaid
flowchart TD
    A[PiAssistant 构造 · PiAssistant.ts:53] --> B[PiHarness harness 工厂 · :74-85]
    B --> C[createRegistry · :77]
    C --> D[installPiTools registry,db,ownerUserId · :80]
    D --> E[registry.install defineExtension pi.tools · tools/registry.ts:167]
    E --> F[Harness.open storage,models,registry · :83]
    G[createExecutorRunner · providers.ts:469] --> H[executorToolset context · tools/registry.ts:144]
    H --> I[手写 toolCall 循环 · providers.ts:504-531]
```

两条链路刻意分离：对话走 registry + Harness，执行器走 `executorToolset` + 手写循环。工具定义复用同一批 builder，名单各自独立，互不污染。

### 3.3 完整操作流程（5 步）

代码规范之外，项目另外两道硬规则套在外面：**开工前置门**（先确认再动代码）与**进程日志闭环**（状态必须绑真实证据）。

> 建议直接复制 `docs/pi/pi-tool-template.md`（Pi 域专用骨架：立项字段 + 只读/写库两版工具文件代码骨架 + 三处接入清单 + 验证段）建 plan，而非通用 `feature-template.md`。本节讲「为什么这么做」，模板给「复制即填的骨架」。

| 步骤      | 负责人         | 必做动作                                                                                          |
| ------- | ----------- | --------------------------------------------------------------------------------------------- |
| 1 提需求   | 你           | 给出工具名、读写语义、挂对话还是执行器                                                                           |
| 2 出方案   | agent       | 查重（给证据）→ 细化到文件与函数名 → 方案落 `.tasks/`                                                            |
| 3 开工前置门 | agent 出、你确认 | `docs/plan/featureList.md` 加一行（📋规划中）→ 复制 `docs/plan/feature-template.md` 建 plan 并回填链接 → 交你确认 |
| 4 进入执行  | agent       | 改工具层与装配、补测试、同步文档                                                                              |
| 5 验证收口  | 你跑、agent 回写 | 你手动跑门禁 → agent 在 plan「完成记录」贴证据 → 列表行改 ✅                                                       |

第 3 步与第 5 步不可跳过：状态标 ✅ 不靠口头叙述，plan 完成记录必须贴 `git diff --stat` / 测试输出 / commit hash 至少其一，用户可抽查打回。

### 3.4 三种场景

#### 场景 A：给对话链路加一个工具（21 → 22）

主文件：**新建** `src/server/pi/tools/<能力目录>/<工具名 kebab>.ts`（能力目录 = `catalog`/`memory`/`task`/`proposal`/`time` 之一），并在 `tools/registry.ts` 登记。

1. 新建独立文件：`export function xxxTool(context: PiToolContext)`，内部 `return defineTool({...})`。
2. 在 `tools/registry.ts` import 该 builder，并在 `PI_TOOL_NAMES`（`registry.ts:50-72`）追加工具名。
3. 在 `installPiTools` 的 `tools` 数组（`registry.ts:169-184`）加入 `xxxTool(context)`。
4. 在 `SYSTEM_PROMPT`（`registry.ts:86-100`）补工具说明，含时间与写库口径。
5. 在 `tests/unit/pi-tools-registry.test.ts` 核对名单一致性与 schema 断言（新 builder import 也要加一行）。

#### 场景 B：给执行器链路加一个工具（5 → 6）

主文件：**新建** `src/server/pi/tools/<能力目录>/<工具名 kebab>.ts` + `src/server/pi/providers.ts`。

1. 优先复用已有 builder；新 builder 的 `execute` **只能用 `args`**——`providers.ts:423-424,529` 传入的 `api`/`context` 是空桩。
2. 在 `tools/registry.ts` import 该 builder，并在 `PI_EXECUTOR_TOOL_NAMES`（`registry.ts:78-84`）追加工具名。
3. 在 `executorToolset(context)`（`registry.ts:144-152`）加入 `xxxTool(context)`。
4. 更新 `EXECUTOR_SYSTEM_PROMPT`（`providers.ts:540-548`）。
5. `callWithFallback` 的 toolCall 循环（`providers.ts:504-531`）**不用改**：它从 `executorToolset` 自动派生 `tools` 与 `toolMap`，名单外的调用会得到「未知工具」结果。
6. 在 `tests/unit/pi-tools-registry.test.ts` 核对执行器名单断言与越权工具 banned 列表。


#### 场景 C：加一个插件（新 extension）

仓库当前无先例，按 pi-durable 扩展点做：

1. 新建 `defineExtension({name, tools?, sections?, hooks?, wraps?, tasks?})`，扩展名在 registry 内唯一。
2. 在 `PiAssistant.ts:74-85` 的 harness 工厂里 `registry.install(plugin)`，可与 `installPiTools` 并存；或扩展后者的 `tools` / `sections`。
3. 需要按会话开关时用 `AgentState.extensions` / `configure()`，本仓尚未使用，需单独设计与验证。
4. section key 不带点号；同名工具后装的会覆盖先装的，注意顺序。

### 3.5 实施清单（原子化）

1. 确认目标场景：A 对话工具 / B 执行器工具 / C 新扩展，并给出工具或插件名。
2. 判断读写语义：只读标 `replay: "safe"`；写库准备 `auditAndUsage` 的 `entry` 与 `guard`。
3. 场景 A/B：在 `src/server/pi/tools/<能力目录>/` 新建 `<工具名 kebab>.ts`，导出 `xxxTool(context: PiToolContext)`，填齐 `name` / `description` / `parameters` / `execute`；场景 C：新建 extension 文件。
4. 场景 A：在 `PI_TOOL_NAMES` 追加名字；场景 B：在 `PI_EXECUTOR_TOOL_NAMES` 追加名字。
5. 场景 A：在 `installPiTools` 的 tools 数组接入；场景 B：在 `executorToolset` 接入。
6. 场景 A：补 `SYSTEM_PROMPT`；场景 B：补 `EXECUTOR_SYSTEM_PROMPT`。
7. 场景 C：新建 `defineExtension` 并在 `PiAssistant.ts:74-85` 的 harness 工厂 `registry.install()`。
8. 在 `tests/unit/pi-tools-registry.test.ts` 补或核对名单一致性断言与执行器权限断言。
9. 若变动行为边界，先写 ADR（`docs/novel-cms/adr/`）再引用。
10. 走 §3.3 第 3 步：`featureList.md` 加行 + 复制 `feature-template.md` 建 plan + 交用户确认。
11. 用户确认后进入执行，完成第三、四篇的改动。
12. `git diff --check` 无输出，改动限定在范围内。
13. 交用户手动跑 `.microfeed-gate-subset`；agent 据实贴证据回写状态。

---

## 第四篇 开发规范（RED LINE）

### 4.1 工具文件结构与命名

**规范 4.1.1（一工具一文件）**：每个工具实现独占 `src/server/pi/tools/<能力目录>/<工具名 kebab>.ts`，导出一个 builder：

```typescript
export function xxxTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({name, description, parameters, execute});
}
```

- 文件名 kebab-case（`get-fang-body.ts`），导出函数 camelCase + `Tool` 后缀（`catalogGetFangBodyTool`）。**一个工具文件只导出一个 builder**。
- 唯一例外：`time/now.ts` 的 `timeNowTool()` **不接 `context`**（纯时间计算，无 db / 账号依赖）。

**规范 4.1.2（依赖方向）**：工具文件之间**禁止互相 import**。依赖只允许指向四类：

| 允许的依赖                                         | 例                                                                                             |
| --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `./shared`（同能力目录）或 `../shared`（跨到 `tools/` 根） | `PiToolContext` / `text` / `all` / `auditAndUsage`                                            |
| `@/shared/*`                                  | `AppError` / `randomShortUUID` / `PI_TASK_STATUSES`                                           |
| npm 包                                         | `@earendil-works/pi-durable` / `pi-schema`                                                    |
| 少数 sibling（二级目录用 `../../`，一级用 `../`）          | `../../errors` / `../../store` / `../../pending-actions` / `../../action-log` / `../../types` |

路径深度按文件所在层取：`tools/<能力目录>/x.ts`（二级）用 `../../`；`tools/shared.ts`、`tools/registry.ts`（一级）用 `../`。写完用 `tsc --noEmit` 验（`TS2307 Cannot find module` = 深度写错）。

**规范 4.1.3（类型导入）**：`tsconfig` 启用 `verbatimModuleSyntax`，类型必须 `import type`。`PiToolContext` 一律单独一行 `import type {PiToolContext} from "../shared";`，与同模块的值 import 分开（违反报 `TS1484`）。

### 4.2 `defineTool` 字段标准

| 字段                            | 规范要求                                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `name`                        | 与两份名单之一**逐字一致**；命名用动作语义（`writeFact` 非 `factWrite`）                                                                      |
| `description`                 | 写给**模型**看，不是写给未来的自己。必须让模型判断「何时该调」；测试要求长度 > 8 字符。反例「估算工时用的工具」→ 正例「根据任务描述和历史迭代速度估算工时，当用户询问需要多长时间时使用」                      |
| `parameters`                  | 用 `pi-schema` 的 `obj` / `str` / `int` / `bool` / `oneOf` / `opt`。**禁用** TypeBox `Type`。枚举字段用 `oneOf`，不用字面量 union（跨模型兼容） |
| `execute(args, api, context)` | 返回 `{output, details}` 或抛错。**禁止**返回 error-shaped 对象（不会置错误标志）——工具真的失败就 `throw new AppError(...)`                         |

**规范 4.2.1（输出双层）**：`output`（`content`）是**模型看到的**，保持短、人类可读；机器可读的完整载荷放 `details`。本仓用 `text(value)`（`shared.ts:46`）构造 `content`，长文本用 `clampText`（`shared.ts:55`）截断到 `BODY_LIMIT`。

**规范 4.2.2（参数边界）**：参数 schema 只描述「模型可决定的输入」。系统已知、不该由模型指定的量（尤其账号）走 `PiToolContext` 闭包。

### 4.3 RED LINE（违反即测试红或越权）

**RED LINE #1 账号隔离**：`ownerUserId` **不得出现在任何工具的参数 schema 里**。它由 `claimOwner()` 固化进 `PiToolContext` 闭包，工具只从 `context.ownerUserId` 取。测试 `pi-tools-registry.test.ts:80-88` 逐工具断言——**违反即测试红**。

**RED LINE #2 审计与事务**：自动写工具必须把「业务写 + 审计日志 + 用量」塞进**同一个 `db.batch`**，任一步失败整批回滚。复用 `auditAndUsage(context, now, entry, guard?)`（`shared.ts:75`）。当「业务写是否真正生效」存在并发二义时（如 `writeFactCorrect` 的旧行转历史），必须给 `guard`（`{sql, binds}`，范式见 `shared.ts:36-38` 的 `FACT_SUPERSEDED_GUARD_SQL`），防「审计说写成功、目标表其实没动」的假记录。

**RED LINE #3 查询与索引**：只查 `tools/shared.ts:12` 正面清单内的表 + `pi_*` 业务表；**禁碰** `items` / `channels` / `ext_category` / `ext_book_stats` / `ext_book_status`。名称检索一律走前缀区间 `name >= ? AND name < prefixUpperBound(?)`（`shared.ts:51`），**禁用 `LIKE '%x%'`**（中缀通配只能全扫）。小表（≤101 行）允许全扫。新增索引前先跑 `EXPLAIN QUERY PLAN`。

**RED LINE #4 fast-fail**：无效输入**就地抛** `AppError(PI_ERRORS.invalidInput, 400)`；空账号 400。**禁止**捕获后 fallback、禁止 mock、禁止返回 error-shaped 对象凑成功。唯一例外：`writeTask` 的 `dueAt` 解析失败抛原生 `Error`（历史约定）。

**RED LINE #5 权限边界**：`executorToolset` 只装任务域 5 工具；越权写工具（`writeFact` / `writeNote` / `proposeRuleChange` / `proposeTaskComplete` / `catalog*` / `factSearch` / `noteSearch`）**刻意不给**。执行器侧 `execute` 只能用 `args`（`api`/`context` 是空桩）。

**RED LINE #6 名单同步**：两份手写名单刻意**不合并**（语义不同）。`PI_TOOL_NAMES`（`registry.ts:50-72`，21）与 `PI_EXECUTOR_TOOL_NAMES`（`registry.ts:78-84`，5）。加/改/删工具时**名单 + tools 数组 + system prompt** 三处同批改（现集中在 `tools/registry.ts`）。唯一自动兜底是 `tests/unit/pi-tools-registry.test.ts`——改名单必同批改测试。

---

## 第五篇 工作流门禁与自检清单

### 5.1 开发工作流门禁（项目硬规则）

**门禁 1（开工前置门）**：动代码前必须走完——① `docs/plan/featureList.md` 加一行（📋规划中）→ ② 复制 `docs/pi/pi-tool-template.md`（Pi 专用骨架，内含工具文件代码骨架与接入清单）建 plan 并回填链接 → ③ 交用户确认。**先出方案待用户「进入执行」才动代码**。

**门禁 2（进程日志闭环）**：状态标 ✅ 不靠口头叙述。plan「完成记录」必须贴 `git diff --stat` / 测试构建真实输出 / commit hash 至少其一；用户可 `/process-log-audit` 抽查打回。

**门禁 3（门禁只由用户触发）**：普通任务**只写测试不运行**。agent 不自行跑 `yarn test` / `typecheck` / `check` / 构建 / dev server 凑证据；唯一触发是用户手动 `.microfeed-gate-subset`。自验用只读探针（`EXPLAIN QUERY PLAN`、行数、字节数）。

**门禁 4（文档同步）**：改行为边界先写 ADR 再引用；仅补数字口径可直接改。改完同步本文相关数字与行号。

### 5.2 提交前自检清单

- [ ] 新工具落在 `tools/<能力目录>/<kebab>.ts`，只导出一个 `xxxTool` builder
- [ ] 工具间无互相 import；依赖只指向规范 4.1.2 四类；路径深度正确
- [ ] `PiToolContext` 用 `import type` 单独一行
- [ ] 归类明确（只读 / 自动写 / 提议），`replay` 标记符合（只读必标 safe，有副作用禁标）
- [ ] `name` 与名单逐字一致；`description` 写给模型、> 8 字符
- [ ] `parameters` 用 `pi-schema`；**无 `ownerUserId`**
- [ ] 自动写：业务写 + `auditAndUsage` 同批 `db.batch`；并发二义给了 `guard`
- [ ] 查询走正面清单表；名称检索走前缀区间，无 `LIKE '%x%'`
- [ ] 错误 fast-fail 抛 `AppError`，无 fallback / mock
- [ ] 名单 + tools 数组 + system prompt 三处同批改；测试同批改
- [ ] 走完门禁 1 + 门禁 2
- [ ] `git diff --check` 无输出

---

## 附：易混淆口径速查

| 口径     | 值                       | 说明                                                                                         |
| ------ | ----------------------- | ------------------------------------------------------------------------------------------ |
| 唯一工具总数 | **22**                  | `PI_TOOL_NAMES`(21) ∪ `PI_EXECUTOR_TOOL_NAMES`(5) 去重 4 = 22，↔ 22 个工具文件                     |
| 对话集工具数 | **21**                  | `installPiTools` 装的全量集 = 14 只读 + 5 自动写 + 2 提议                                              |
| 执行器白名单 | **5**                   | `executorToolset` = `timeNow`/`taskList`/`writeTask`/`writeTaskUpdate`/`writeTaskComplete` |
| 自动写工具  | **全系统 6 / 对话集 5**       | 第 6 个是 `writeTaskUpdate`，仅执行器                                                              |
| 只读工具   | **14**                  | 全部标 `replay: "safe"`                                                                       |
| 提议工具   | **2**                   | `proposeRuleChange` / `proposeTaskComplete`，走 `pi_pending_action`                          |
| 审计     | **`pi_action_log` 可回滚** | 当前状态：自动写记审计流水，可按 log id 回滚；ADR-0095（纯只读追溯、删回滚原语）**在途未提交**，提交后需同步本行                         |
| 包名     | `@earendil-works/*`     | 非 `@mariozechner/pi*`                                                                      |

## 相关

- 模块总览：`docs/pi/index.md`
- 加工具/扩展立项模板：`docs/pi/pi-tool-template.md`
- 部署验证清单：`docs/pi/deploy-verify.md`
- 执行器 ADR：`docs/novel-cms/adr/0089` / `0090` / `0091`
- 多 agent 会话身份 ADR：`docs/novel-cms/adr/0096-pi-multi-agent-session-identity.md`
- 默认 agent 与会话身份列 ADR：`docs/novel-cms/adr/0098-pi-default-agent-and-identity-columns.md`
- 功能进程日志：`docs/plan/featureList.md`、`docs/plan/feature-template.md`
