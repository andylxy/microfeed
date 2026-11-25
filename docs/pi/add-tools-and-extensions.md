---
title: Pi agent 工具与扩展新增 runbook
description: 给后台 Pi agent 新增工具（tool）或插件（extension）的操作规范——不改包源码，用 defineTool / defineExtension 在本仓装配；含开工前置门、对话与执行器两条链路差异、账号隔离红线、验证与证据回写。
---

本 runbook 回答一件事：项目 AI 用 **Pi agent**（第三方 npm 包安装），要给它增加工具或插件时按什么顺序操作。

读完你能做到：判断要改哪条链路、写出符合红线的新工具、让两份名单与 system prompt 同步、让测试兜住漂移、按项目规则留下可复核证据。

**适用范围**：`src/server/pi/` 下的工具层与两条装配链路。**不适用**：升级 Pi 包版本、改 `node_modules`、接外部 MCP server（本仓无先例，需另出方案）。

本文行号核对于 2026-11-25。**行号会漂移，以函数名为稳定锚点**。

> **⚠️ 2026-11-25 工具层物理重组**：`src/server/pi/tools.ts` 已从单文件（原 1021 行）退成**纯 re-export barrel**（19 行），22 个工具实现拆到 `src/server/pi/tools/` 子目录（`catalog/` 7 + `memory/` 7 + `task/` 5 + `proposal/` 2 + `time/now.ts` 1 + `shared.ts` + `registry.ts`）。下文提到「主文件 `tools.ts`」处，**新建工具应落在 `tools/` 下的独立文件**；两份名单、`SYSTEM_PROMPT`、`installPiTools`、`executorToolset` 现位于 `tools/registry.ts`。详见 §5 场景 A/B 与 §10。

## 1. 先纠正三个口径

| 常见误解 | 事实（已核对源码） |
| --- | --- |
| 包名是 `@mariozechner/pi*` | 本仓是 `@earendil-works/chord` / `pi-ai` / `pi-durable` / `pi-schema`（均 `~1.5.0`，锁文件解析 1.5.2）+ `agents@0.33.0`，见 `package.json:67-70,76` |
| 加工具要改包或 `yarn add` 新依赖 | 扩展点是包已导出的 `defineTool` / `defineExtension` / `section`，在**本仓源码**里定义并 `registry.install()`；不需要新包 |
| 对话 19 个工具、执行器 4 个 | 对话 **21** 个（`src/server/pi/tools/registry.ts:50-72`）、执行器 **5** 个（`tools/registry.ts:78-84`）。19/4 是旧文档口径，见本文 §8 |

## 2. 架构概述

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

## 3. 包提供的扩展位 vs 本仓使用

扩展位定义在 `node_modules/@earendil-works/pi-durable/dist/harness/types.d.ts:351-361`。

| 扩展位 | 作用 | 本仓现状 |
| --- | --- | --- |
| `tools` | `ToolRegistration[]` | 已用：对话 21 / 执行器 5 |
| `sections` | `section(key, render)` 注入 system prompt | 已用：`pi-system`（`tools/registry.ts:185`） |
| `hooks` / `wraps` / `tasks` | 任务钩子、包装工具或 prompt 段、后台任务 | 未用 |
| `AgentState.extensions/tools/modelTools/configure` | 按会话开关扩展、延迟加载工具 | 未用 |
| MCP bridge（`callers:["tools"]` + `api.executeTool()`） | 接外部 MCP server | 未用，需单独设计 |

**约束**：section key 不能带点号（`pi.system` 会抛错，历史踩坑，故用 `pi-system`）。

## 4. 完整操作流程（5 步）

上一版规范只覆盖第 4 步「怎么改代码」。项目另外两道硬规则套在外面：**开工前置门**（先确认再动代码）与**进程日志闭环**（状态必须绑真实证据）。

| 步骤 | 负责人 | 必做动作 |
| --- | --- | --- |
| 1 提需求 | 你 | 给出工具名、读写语义、挂对话还是执行器 |
| 2 出方案 | agent | 查重（给证据）→ 细化到文件与行号 → 方案落 `.tasks/` |
| 3 开工前置门 | agent 出、你确认 | `docs/plan/featureList.md` 加一行（📋规划中）→ 复制 `docs/plan/feature-template.md` 建 plan 并回填链接 → 交你确认 |
| 4 进入执行 | agent | 改工具层与装配、补测试、同步文档 |
| 5 验证收口 | 你跑、agent 回写 | 你手动跑门禁 → agent 在 plan「完成记录」贴证据 → 列表行改 ✅ |

第 3 步与第 5 步不可跳过：状态标 ✅ 不靠口头叙述，plan 完成记录必须贴 `git diff --stat` / 测试输出 / commit hash 至少其一，用户可抽查打回。

## 5. 三种场景的修改规范

### 场景 A：给对话链路加一个工具（21 → 22）

主文件：**新建** `src/server/pi/tools/<能力目录>/<工具名 kebab>.ts`（能力目录 = `catalog`/`memory`/`task`/`proposal`/`time` 之一），并在 `tools/registry.ts` 登记。

1. 新建独立文件：`export function xxxTool(context: PiToolContext)`，内部 `return defineTool({...})`；依赖只指向 `../shared`、`@/shared/*`、npm 包与少数 `../../` sibling（对照同目录既有文件）。
2. 在 `tools/registry.ts` import 该 builder，并在 `PI_TOOL_NAMES`（`registry.ts:50-72`）追加工具名。
3. 在 `installPiTools` 的 `tools` 数组（`registry.ts:169-184`）加入 `xxxTool(context)`。
4. 在 `SYSTEM_PROMPT`（`registry.ts:86-100`）补工具说明，含时间与写库口径。
5. 在 `tests/unit/pi-tools-registry.test.ts` 核对名单一致性与 schema 断言（新断言的 22 builder import 也要加一行）。

### 场景 B：给执行器链路加一个工具（5 → 6）

主文件：**新建** `src/server/pi/tools/<能力目录>/<工具名 kebab>.ts` + `src/server/pi/providers.ts`。

1. 优先复用已有 builder；新 builder 的 `execute` **只能用 `args`**——`providers.ts:423-424,529` 传入的 `api`/`context` 是空桩。
2. 在 `tools/registry.ts` import 该 builder，并在 `PI_EXECUTOR_TOOL_NAMES`（`registry.ts:78-84`）追加工具名。
3. 在 `executorToolset(context)`（`registry.ts:144-152`）加入 `xxxTool(context)`。
4. 更新 `EXECUTOR_SYSTEM_PROMPT`（`providers.ts:540-548`），顺手修正「没有任何能标完成或提议完成的工具」这句陈旧文案。
5. `callWithFallback` 的 toolCall 循环（`providers.ts:504-531`）**不用改**：它从 `executorToolset` 自动派生 `tools` 与 `toolMap`，名单外的调用会得到「未知工具」结果。
6. 在 `tests/unit/pi-tools-registry.test.ts` 核对执行器名单断言（`:86-91`）与越权工具 banned 列表（`:107-119`）。

### 场景 C：加一个插件（新 extension）

仓库当前无先例，按 pi-durable 扩展点做：

1. 新建 `defineExtension({name, tools?, sections?, hooks?, wraps?, tasks?})`，扩展名在 registry 内唯一。
2. 在 `PiAssistant.ts:74-85` 的 harness 工厂里 `registry.install(plugin)`，可与 `installPiTools` 并存；或扩展后者的 `tools` / `sections`。
3. 需要按会话开关时用 `AgentState.extensions` / `configure()`（types.d.ts:394-434），本仓尚未使用，需单独设计与验证。
4. section key 不带点号；同名工具后装的会覆盖先装的，注意顺序。

## 6. 工具定义规范与数据结构

`defineTool` 必填字段（类型见 `pi-durable/dist/harness/types.d.ts:285-318`）：

| 字段 | 要求 |
| --- | --- |
| `name` | 与两份名单之一逐字一致 |
| `description` | 足够让模型辨识，测试要求长度大于 8 字符 |
| `parameters` | 用 `pi-schema` 的 `obj` / `str` / `int` / `bool` / `oneOf` / `opt`，不再用 TypeBox `Type` |
| `execute(args, api, context)` | 返回 `{output, details}`；失败时返回 `isError: true` 或抛 `AppError` |

可选字段：`replay`（只读工具标 `"safe"`）、`prepareArguments`、`callers`、`deferred`、`outputLimits`、`structuredOutputSchema`。

**数据结构改动清单**：`PI_TOOL_NAMES` / `PI_EXECUTOR_TOOL_NAMES`（两份手写名单刻意不合并，靠测试兜漂移）、`installPiTools` 的 tools 数组、`executorToolset` 返回值、`SYSTEM_PROMPT` / `EXECUTOR_SYSTEM_PROMPT`、测试断言。

## 7. RED LINE（违反即测试红或越权）

1. `ownerUserId` **不得进任何工具参数 schema**。它由 `claimOwner()`（`PiAssistant.ts:97-105`）固化进 `PiToolContext` 闭包；测试 `pi-tools-registry.test.ts` 逐工具断言 schema 无此字段。
2. 自动写工具把「业务写 + 审计 + 用量」塞进**同一个 `db.batch`**，复用 `auditAndUsage(context, now, entry, guard?)`（`tools/shared.ts:75`）；并发第二次调用靠 `guard` 防假审计。
3. 只查 `tools/shared.ts:12` 正面清单内的表；名称检索走前缀区间（`prefixUpperBound`，`tools/shared.ts:51`），不用 `LIKE '%x%'` 全扫。
4. 名单、tools 数组、system prompt 三处同批改（现集中在 `tools/registry.ts`）；测试用「数量 + 排序后名单相等」兜漂移（`pi-tools-registry.test.ts`）。
5. 执行器最小权限：越权写工具（`writeFact` / `writeNote` / `proposeRuleChange` / `proposeTaskComplete` / `catalog*` / `factSearch` / `noteSearch`）不进白名单。
6. fast-fail：无效输入抛 `AppError(PI_ERRORS.invalidInput, 400)`，空账号 400；不捕获、不 fallback、不 mock。

## 8. 三处陈旧口径（改时需同步）

1. `docs/pi/index.md:16,58,133` 与 `.tasks/2026-11-09-pi-ai-module-spec.md:59,133,315-321` 写 19 个工具，实际 21。
2. `docs/novel-cms/adr/0090-pi-executor-deterministic-criteria.md:115` 与 `docs/plan/2026-11-22-pi-rule-executor-phase2.md:155,176` 写 4 个执行器工具，实际 5（ADR-0091 后加回 `writeTaskComplete`）。
3. `providers.ts:544-545` 的 `EXECUTOR_SYSTEM_PROMPT` 声称没有能标完成的工具，与白名单持有 `writeTaskComplete` 矛盾，`2026-11-22-pi-rule-executor-phase2.md:246` 已记载应改未改。

变更行为边界时先写 ADR 再引用（ADR 先于引用落盘）；仅补数字口径可直接改。

## 9. 依赖管理与验证方法

**依赖**：不需要新增包。`defineTool` / `defineExtension` / `section` 与 `pi-schema` 已在 `package.json`。只有走 MCP 或按会话 `configure()` 才需要新设计与依赖评估。

**验证**：唯一自动兜底是 `tests/unit/pi-tools-registry.test.ts`——名单数量与一致性、schema 无 `ownerUserId`、description 长度、空账号 400、执行器写权限边界。

**门禁仅由用户手动触发**：普通任务只写测试不运行；唯一触发是用户手动 `.microfeed-gate-subset`。agent 不自行跑 `yarn test` / `typecheck` / `check` / 构建。

## 10. 实施边界

- **范围内**：`src/server/pi/tools.ts`、`src/server/pi/providers.ts`、`PiAssistant.ts`、`tests/unit/pi-tools-registry.test.ts`，以及 §8 三处文档口径。
- **排除**：不改 `node_modules` 包源码、不升级包版本、不动 D1 表结构（新工具要写新表时另出迁移与 ADR）。
- **新增文件**：场景 A/B/C **均允许**。场景 A/B 落位 `src/server/pi/tools/<能力目录>/<工具名 kebab>.ts`（2026-11-25 起每工具一文件，新工具即新文件）；场景 C 落位 `src/server/pi/` 下的 extension 文件。
- **文档同步**：改行为边界先落 ADR；补数字口径直接改。
- **验证**：测试改写后不自行运行，等用户手动门禁。

## 11. 实施清单（原子化）

1. 确认目标场景：A 对话工具 / B 执行器工具 / C 新扩展，并给出工具或插件名。
2. 判断读写语义：只读标 `replay: "safe"`；写库准备 `auditAndUsage` 的 `entry` 与 `guard`。
3. 场景 A/B：在 `src/server/pi/tools/<能力目录>/` 新建 `<工具名 kebab>.ts`，导出 `xxxTool(context: PiToolContext)`，填齐 `name` / `description` / `parameters` / `execute`，参数表禁止出现 `ownerUserId`；场景 C：新建 extension 文件。
4. 场景 A：在 `PI_TOOL_NAMES` 追加名字；场景 B：在 `PI_EXECUTOR_TOOL_NAMES` 追加名字。
5. 场景 A：在 `installPiTools` 的 tools 数组接入；场景 B：在 `executorToolset` 接入。
6. 场景 A：补 `SYSTEM_PROMPT`；场景 B：补 `EXECUTOR_SYSTEM_PROMPT` 并修正完成工具陈旧文案。
7. 场景 C：新建 `defineExtension` 并在 `PiAssistant.ts:74-85` 的 harness 工厂 `registry.install()`，扩展名唯一、section key 不带点号。
8. 在 `tests/unit/pi-tools-registry.test.ts` 补或核对名单一致性断言与执行器权限断言。
9. 按 §8 同步三处文档数字；若变动行为边界，先写 ADR 再引用。
10. 走 §4 第 3 步：`featureList.md` 加行 + 复制 `feature-template.md` 建 plan + 交用户确认。
11. 用户确认后进入执行，完成 §5 与 §6 的改动。
12. `git diff --check` 无输出，改动限定在 §10 实施边界内。
13. 交用户手动跑 `.microfeed-gate-subset`；agent 据实贴证据回写状态，不自行运行门禁。

## 相关

- 模块总览：`docs/pi/index.md`
- 部署验证清单：`docs/pi/deploy-verify.md`
- 技术规范：`.tasks/2026-11-09-pi-ai-module-spec.md`
- 执行器相关 ADR：`docs/novel-cms/adr/0089-pi-rule-executor-task-closure.md`、`0090-pi-executor-deterministic-criteria.md`、`0091-pi-executor-run-once-complete.md`
- 功能进程日志：`docs/plan/featureList.md`、`docs/plan/feature-template.md`
