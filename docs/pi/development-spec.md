---
title: Pi agent 开发规范
description: 给后台 Pi agent 开发能力（工具 / 扩展 / 提示词 / 装配）时必须遵守的规范性约束——工具设计标准、读写分类、账号隔离、审计与事务、权限边界、名单同步、开发工作流门禁。基于 @earendil-works/pi-durable 官方扩展模型 + 本仓 2026-11-25 源码核对。
---

本文是 `docs/pi/index.md` 的**开发规范分册**，回答「在本仓给 Pi agent 开发能力时，哪些是必须遵守的硬规则、哪些是官方推荐实践」。它不重复另外两册的内容：

| 分册 | 回答的问题 | 性质 |
| --- | --- | --- |
| `architecture.md` | 当前代码**怎么跑**（四层 / 四路径 / 三段提示词） | 描述性 |
| `add-tools-and-extensions.md` | 加一个工具/扩展的**操作步骤**（5 步 + 场景 A/B/C） | 操作性 runbook |
| **本文** | 开发时**必须遵守什么**（设计标准 + 红线 + 工作流门禁） | **规范性** |

行号核对于 2026-11-25。**行号会漂移，以函数名 / 常量名为稳定锚点**。

## 1. 平台底层：官方扩展模型（本仓事实标准）

本仓的 Pi agent 建在 `@earendil-works/pi-durable`（`~1.5.0`）+ `pi-ai` / `pi-schema` / `chord` + `agents@0.33.0` 之上（`package.json:67-70,76`）。官方扩展模型是本规范的全部底层依据：

```mermaid
flowchart LR
    A["defineExtension<br/>name + 五扩展位"] --> B["tools<br/>ToolRegistration[]"]
    A --> C["sections<br/>section(key, render)"]
    A --> D["hooks / wraps / tasks<br/>本仓未用"]
    B --> E["registry.install()"]
    C --> E
    E --> F["每个会话存扩展名<br/>不存 registry 内容"]
```

| 官方概念 | 本仓落点 | 规范含义 |
| --- | --- | --- |
| `defineExtension({name, tools, sections, …})` | `tools/registry.ts` 的 `installPiTools` | 扩展名在 registry 内唯一；五扩展位本仓只用 `tools` + `sections` |
| `defineTool({name, description, parameters, execute, replay?})` | `tools/<能力目录>/<工具名 kebab>.ts` | 每工具一文件，导出 `xxxTool(context)` builder |
| `section(key, render)` | `section("pi-system", () => SYSTEM_PROMPT)` | system prompt 每次请求前由各扩展的 sections 重建；**key 不能带点号**（`pi.system` 抛错，历史踩坑） |
| `replay: "safe"` | 14 个只读工具 | 官方持久化契约：只读工具崩溃后可安全重跑；有副作用的工具**不得**标 safe |
| 会话存扩展名（非内容） | DO SQLite transcript | 改 section 内容下一次请求即生效，无需迁移 |

**规范 1.1**：新能力一律通过 `defineTool` / `defineExtension` 在**本仓源码**装配，`registry.install()` 注册。**禁止**改 `node_modules` 包源码、禁止为加工具而新增 npm 依赖（`defineTool` / `defineExtension` / `section` / `pi-schema` 已在 `package.json`）。

## 2. 工具文件结构与命名

**规范 2.1（一工具一文件）**：每个工具实现独占一个文件 `src/server/pi/tools/<能力目录>/<工具名 kebab>.ts`，导出一个 builder：

```typescript
export function xxxTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({name, description, parameters, execute});
}
```

- 能力目录 = `catalog` / `memory` / `task` / `proposal` / `time` 之一（新增能力类别需先在本文 §2.2 拍板）。
- 文件名 kebab-case（`get-fang-body.ts`），导出函数 camelCase + `Tool` 后缀（`catalogGetFangBodyTool`）。**一个工具文件只导出一个 builder**。
- 唯一例外：`time/now.ts` 的 `timeNowTool()` **不接 `context`**（纯时间计算，无 db / 账号依赖）。

**规范 2.2（依赖方向）**：工具文件之间**禁止互相 import**。依赖只允许指向四类：

| 允许的依赖 | 例 |
| --- | --- |
| `./shared`（同能力目录）或 `../shared`（跨到 `tools/` 根） | `PiToolContext` / `text` / `all` / `auditAndUsage` |
| `@/shared/*` | `AppError` / `randomShortUUID` / `PI_TASK_STATUSES` |
| npm 包 | `@earendil-works/pi-durable` / `pi-schema` |
| 少数 `../../` sibling（二级目录）/ `../` sibling（一级） | `../../errors` / `../../store` / `../../pending-actions` / `../../action-log` / `../../types` |

路径深度按文件所在层取：`tools/<能力目录>/x.ts`（二级）用 `../../`；`tools/shared.ts`、`tools/registry.ts`（一级）用 `../`。写完用 `tsc --noEmit` 验（`TS2307 Cannot find module` = 深度写错）。

**规范 2.3（类型导入）**：`tsconfig` 启用 `verbatimModuleSyntax`，类型必须 `import type`。`PiToolContext` 一律单独一行 `import type {PiToolContext} from "../shared";`，与同模块的值 import 分开（违反报 `TS1484`）。

## 3. 读写分类（工具三分法）

每个工具必须归入且仅归入下面三类之一。分类决定它的 `replay` 标记、审计义务与权限归属。计数按**全系统唯一工具**（22 个）：

| 类别 | 数量 | `replay` | 审计 | 典型工具 |
| --- | --- | --- | --- | --- |
| **只读** | 14 | `"safe"` | 无 | `timeNow`、`catalog*`(7)、`factSearch/Get`、`noteSearch/Get`、`taskList`、`ruleList` |
| **自动写** | 6 | 不标 | **必须** `auditAndUsage` | `writeFact`、`writeFactCorrect`、`writeNote`、`writeTask`、`writeTaskComplete`、`writeTaskUpdate`（仅执行器） |
| **提议** | 2 | 不标 | 走 `pi_pending_action` | `proposeRuleChange`、`proposeTaskComplete` |

14 + 6 + 2 = 22，与 §2.1 的唯一工具总数一致。注意 `writeTaskUpdate` 是第 6 个自动写工具，但**只在执行器白名单**（§9.1），不进对话 21 工具集——所以对话集的口径是「14 只读 + 5 自动写 + 2 提议 = 21」。两个口径都对，别混用：**全系统 6 个自动写，对话集 5 个**。

**规范 3.1**：只读工具必须标 `replay: "safe"`（崩溃重跑安全）；有副作用的工具**禁止**标 safe——这是官方持久化契约，标错会让崩溃恢复时重复执行写操作。实测 `replay: "safe"` 计数 = 14，与只读类一一对应。

**规范 3.2**：新增工具先问「它改不改库」。不改 → 只读（safe）；立即改 → 自动写（审计 + batch）；改但要人确认 → 提议（写 `pi_pending_action`，TTL 14 天）。**没有第四类**。

## 4. `defineTool` 字段标准

| 字段 | 规范要求 |
| --- | --- |
| `name` | 与 `PI_TOOL_NAMES` / `PI_EXECUTOR_TOOL_NAMES` 之一**逐字一致**；命名用动作语义（`writeFact` 非 `factWrite`） |
| `description` | 写给**模型**看，不是写给未来的自己。必须让模型判断「何时该调」；测试要求长度 > 8 字符。反例「估算工时用的工具」→ 正例「根据任务描述和历史迭代速度估算工时，当用户询问需要多长时间时使用」 |
| `parameters` | 用 `pi-schema` 的 `obj` / `str` / `int` / `bool` / `oneOf` / `opt`。**禁用** TypeBox `Type`。枚举字段用 `oneOf`，不用字面量 union（跨模型兼容） |
| `execute(args, api, context)` | 返回 `{output, details}` 或抛错。**禁止**返回 error-shaped 对象（不会置错误标志）——工具真的失败就 `throw new AppError(...)` |

**规范 4.1（输出双层）**：`output`（`content`）是**模型看到的**，保持短、人类可读；机器可读的完整载荷放 `details`。本仓用 `text(value)`（`shared.ts:46`）构造 `content`，长文本用 `clampText`（`shared.ts:55`）截断到 `BODY_LIMIT`。

**规范 4.2（参数边界）**：参数 schema 只描述「模型可决定的输入」。凡是系统已知、不该由模型指定的量（尤其账号），一律走 `PiToolContext` 闭包，见 §5。

## 5. 账号隔离（RED LINE #1）

**规范 5.1**：`ownerUserId` **不得出现在任何工具的参数 schema 里**。它由 `PiAssistant.claimOwner()`（`PiAssistant.ts:97-105`）固化进 `PiToolContext`（`shared.ts:40-44`）闭包，工具只从 `context.ownerUserId` 取。

这是本仓最硬的安全约束：参数 schema 一旦暴露 `ownerUserId`，模型就能通过参数越权读写别人的账号。`tests/unit/pi-tools-registry.test.ts:80-88` 逐工具断言 `JSON.stringify(tool.parameters)` 不含 `ownerUserId`——**违反即测试红**。

## 6. 审计与事务（RED LINE #2）

**规范 6.1（同批事务）**：自动写工具必须把「业务写 + 审计日志 + 用量」塞进**同一个 `db.batch`**，任一步失败整批回滚。复用 `auditAndUsage(context, now, entry, guard?)`（`shared.ts:75`），它返回 `[prepareActionLog(...), prepareUsage(...)]` 两条语句，与业务写一起进 batch。

**规范 6.2（并发守卫）**：当「业务写是否真正生效」存在并发二义时（如 `writeFactCorrect` 的旧行转历史），必须给 `guard`（`{sql, binds}`）——`shared.ts:36-38` 的 `FACT_SUPERSEDED_GUARD_SQL` 是范式。`guard` 保证「审计说写成功」时目标表**真的动了**，防假审计记录。

## 7. 查询与索引（RED LINE #3）

**规范 7.1（正面清单）**：只查 `tools/shared.ts:12` 注释里的正面清单表 + `pi_*` 业务表；**禁碰** `items` / `channels` / `ext_category` / `ext_book_stats` / `ext_book_status`。

**规范 7.2（名称检索走前缀区间）**：名称类检索一律 `name >= ? AND name < prefixUpperBound(?)`（`shared.ts:51`），吃 `book_info_book_name` / `fang_yao_name` / `zhong_yao_name` 索引。**禁用 `LIKE '%x%'`**（中缀通配只能全扫）。小表（≤101 行，如 `book_info` 12 行 / `ming_ci` 17 行）允许全扫。

**规范 7.3（写索引先验 EQP）**：新增索引前先跑 `EXPLAIN QUERY PLAN`；注意 D1/SQLite 的部分唯一索引 `WHERE col IS NOT NULL` 在参数化查询下会退化全表扫描，要用全量唯一索引 + 写 `NULL` 放行。

## 8. fast-fail 错误处理（RED LINE #4）

**规范 8.1**：无效输入**就地抛** `AppError(PI_ERRORS.invalidInput, 400)`；空账号 400。**禁止**捕获后 fallback、禁止 mock、禁止返回 error-shaped 对象凑成功。唯一例外：`writeTask` 的 `dueAt` 解析失败抛原生 `Error`（历史约定）。

## 9. 权限边界（RED LINE #5）

**规范 9.1（执行器最小权限）**：`executorToolset`（`registry.ts:144-152`）只装任务域 5 工具（`timeNow` / `taskList` / `writeTask` / `writeTaskUpdate` / `writeTaskComplete`）。越权写工具（`writeFact` / `writeNote` / `proposeRuleChange` / `proposeTaskComplete` / `catalog*` / `factSearch` / `noteSearch`）**刻意不给**——cron 无人监督跑。

**规范 9.2（两条链路分离）**：对话走 registry + Harness（完整 21 工具），执行器走 `executorToolset` + 手写 toolCall 循环（`providers.ts:504-531`）。复用同一批 builder，但**执行器侧 `execute` 只能用 `args`**——传入的 `api` / `context` 是空桩。

## 10. 名单同步契约（RED LINE #6）

两份手写名单刻意**不合并**（语义不同：对话全量集 vs 执行器白名单）：

| 名单 | 位置 | 数量 |
| --- | --- | --- |
| `PI_TOOL_NAMES` | `tools/registry.ts:50-72` | 21（对话全量集单一真源） |
| `PI_EXECUTOR_TOOL_NAMES` | `tools/registry.ts:78-84` | 5（执行器白名单，含仅执行器的 `writeTaskUpdate`） |

**规范 10.1（三处同批改）**：加 / 改 / 删工具时，**名单 + tools 数组 + system prompt** 必须同批改（现集中在 `tools/registry.ts`），不能只改一处。

**规范 10.2（测试兜漂移）**：唯一自动兜底是 `tests/unit/pi-tools-registry.test.ts`——名单数量与排序后相等（`:70-78`）、schema 无 `ownerUserId`（`:80-88`）、description > 8（`:91-95`）、空账号 400（`:97-105`）、22 builder name 集合 = 两份名单并集去重（`:107`）、执行器名单与越权 banned 列表。**改名单必同批改测试**。

## 11. 开发工作流门禁（项目硬规则）

工具开发套在两道项目级门禁里，与代码规范同等强制：

**规范 11.1（开工前置门）**：动代码前必须走完——① `docs/plan/featureList.md` 加一行（📋规划中）→ ② 复制 `docs/plan/feature-template.md` 建 plan 并回填链接 → ③ 交用户确认。**先出方案待用户「进入执行」才动代码**。

**规范 11.2（进程日志闭环）**：状态标 ✅ 不靠口头叙述。plan「完成记录」必须贴 `git diff --stat` / 测试构建真实输出 / commit hash 至少其一；用户可 `/process-log-audit` 抽查打回。

**规范 11.3（门禁只由用户触发）**：普通任务**只写测试不运行**。agent 不自行跑 `yarn test` / `typecheck` / `check` / 构建 / dev server 凑证据；唯一触发是用户手动 `.microfeed-gate-subset`。自验用只读探针（`EXPLAIN QUERY PLAN`、行数、字节数）。

**规范 11.4（文档同步）**：改行为边界先写 ADR（`docs/novel-cms/adr/`）再引用；仅补数字口径可直接改。改完同步 `architecture.md` / `add-tools-and-extensions.md` 的相关数字与行号。

## 12. 提交前自检清单

按序过一遍，全绿才算可交付：

- [ ] 新工具落在 `tools/<能力目录>/<kebab>.ts`，只导出一个 `xxxTool` builder
- [ ] 工具间无互相 import；依赖只指向 §2.2 四类；路径深度正确
- [ ] `PiToolContext` 用 `import type` 单独一行
- [ ] 归类明确（只读 / 自动写 / 提议），`replay` 标记符合 §3.1
- [ ] `name` 与名单逐字一致；`description` 写给模型、> 8 字符
- [ ] `parameters` 用 `pi-schema`；**无 `ownerUserId`**
- [ ] 自动写：业务写 + `auditAndUsage` 同批 `db.batch`；并发二义给了 `guard`
- [ ] 查询走正面清单表；名称检索走前缀区间，无 `LIKE '%x%'`
- [ ] 错误 fast-fail 抛 `AppError`，无 fallback / mock
- [ ] 名单 + tools 数组 + system prompt 三处同批改；测试同批改
- [ ] 走完 §11 开工前置门 + 进程日志闭环
- [ ] `git diff --check` 无输出

## 相关

- 操作步骤：`docs/pi/add-tools-and-extensions.md`
- 运行架构：`docs/pi/architecture.md`
- 模块总览：`docs/pi/index.md`
- 部署验证：`docs/pi/deploy-verify.md`
- 功能进程日志：`docs/plan/featureList.md`、`docs/plan/feature-template.md`
- 执行器 ADR：`docs/novel-cms/adr/0089` / `0090` / `0091`
