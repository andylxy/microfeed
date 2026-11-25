---
title: Pi 模块架构全景
description: 当前 Pi agent 的完整架构——入口、会话装配、工具扩展、模型四条运行路径，以及三段提示词的注入方式。基于 2026-11-25 源码核对。
---

本文是 `docs/pi/index.md` 的架构分册，描述**当前代码实际怎么跑**，核对日期 2026-11-25。工具数量以源码为准（对话 21 / 执行器 5），旧文档中的 19 / 4 口径见本文 §5。

全文分四层、四路径、三段提示词。先给总览，再逐层展开。

## 1. 四层总览

```mermaid
flowchart TD
    A["① 入口层<br/>/[adminPath]/ajax/pi/*<br/>48 handler + 两枚权限码"]
    B["② 会话装配层<br/>PiAssistant（Durable Object）<br/>claimOwner + PiHarness + registry"]
    C["③ 能力层<br/>tools.ts<br/>1 扩展 + 21 工具 + pi-system section"]
    D["④ 模型层<br/>providers.ts + ai-transport.ts<br/>buildModels + callWithFallback"]
    E["cron 旁路：agent_prompt / executor"]
    A --> B --> C --> D
    E --> D
```

| 层      | 载体                                 | 关键事实                                                                                                                                                     |
| ------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ① 入口   | `src/pages/[adminPath]/ajax/pi/**` | 48 个 handler，每个各自 `requireRbac`；`content:pi:read` 看、`content:pi:manage` 写，`super_admin` 靠 `*` 放行                                                         |
| ② 会话装配 | `PiAssistant.ts:40`（DO）            | `claimOwner()` 固化账号闭包；`Lifecycle.install` → `use(PiHarness)`；harness 工厂 `:74-85` 建 registry、装工具、装配模型、`Harness.open`；`maxTurns=12`；transcript 在 DO SQLite |
| ③ 能力   | `tools/`（2026-11-25 起每工具一文件）       | 1 个扩展 `pi.tools`；21 工具；1 段 prompt section；执行器另有 5 工具白名单                                                                                                  |
| ④ 模型   | `providers.ts` + `ai-transport.ts` | Workers AI 第 1 顺位 + 第三方 priority 升序；坏行跳过；失败切换后聚合 502                                                                                                     |

**四类运行路径**：① 对话（DO，完整 Harness）② `agent_prompt`（cron，一次裸调用）③ `executor`（cron，5 工具循环）④ `digest`（cron，聚合不调 AI）。前两条路径之外，③ 是事实上的「第二 agent」，但走独立 cron 路径，不能从对话界面切过去。

## 2. 工具与扩展

### 2.0 目录结构（2026-11-25 每工具一文件拆分）

工具实现不再堆在单个 `tools.ts`，而是拆到 `src/server/pi/tools/` 子目录。`tools.ts` 本身退成纯 re-export barrel（19 行），保持 3 个调用方的 import 路径不变。

```
src/server/pi/
├── tools.ts                 barrel：仅 re-export 5 值符号 + PiToolContext type
└── tools/
    ├── shared.ts            共享辅助（LIST_LIMIT/BODY_LIMIT/text/clampText/all/auditAndUsage…）+ PiToolContext
    ├── registry.ts          两份名单 + SYSTEM_PROMPT + businessReadTools/writeTools 聚合器 + 两个装配器
    ├── catalog/             7 文件：search-books / get-book / list-chapters / get-receipt / get-fang / get-fang-body / get-yao
    ├── memory/              7 文件：fact-search / fact-get / note-search / note-get / write-fact / write-fact-correct / write-note
    ├── task/                5 文件：task-list / rule-list / write-task / write-task-complete / write-task-update
    ├── proposal/            2 文件：propose-rule-change / propose-task-complete
    └── time/now.ts          1 文件：timeNow（唯一不接 context 的工具）
```

22 个工具文件 ↔ 22 个唯一工具名（`PI_TOOL_NAMES` 21 ∪ `PI_EXECUTOR_TOOL_NAMES` 5，去重 4 个重合 = 22）一一对应。每个工具文件导出一个 `xxxTool(context)` builder（`timeNowTool()` 例外，不接 context），文件之间禁止互相 import，依赖只指向 `shared.ts`、`@/shared/*`、npm 包与少数 `../` sibling。

### 2.1 扩展的两个扩展位

`pi-durable` 的 `Extension` 有 `tools` / `sections` / `hooks` / `wraps` / `tasks` 五个扩展位。本仓只用了前两个：

| 扩展位                         | 本仓内容                                            | 位置                            |
| --------------------------- | ----------------------------------------------- | ----------------------------- |
| `tools`                     | 21 个工具（14 只读 + 5 自动写 + 2 提议）                    | `tools/registry.ts:167-184`   |
| `sections`                  | 1 段 `section("pi-system", () => SYSTEM_PROMPT)` | `tools/registry.ts:185`       |
| `hooks` / `wraps` / `tasks` | 未使用                                             | —                             |

扩展名 `PI_TOOL_EXTENSION = "pi.tools"`（`tools/registry.ts:47`），registry 内唯一；`HarnessSettings.extensions` 缺省时「已安装即选中」。section key 不能带点号（`pi.system` 会抛错）。

### 2.2 21 工具分组

| 类别  | 数量 | 工具名                                                                                                                                               | 语义                                             |
| --- | -- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 只读  | 14 | `timeNow`、`catalogSearchBooks/GetBook/ListChapters/GetReceipt/GetFang/GetFangBody/GetYao`、`factSearch/Get`、`noteSearch/Get`、`taskList`、`ruleList` | 标 `replay:"safe"`；名称检索走前缀区间，不用 `LIKE '%x%'` 全扫 |
| 自动写 | 5  | `writeFact`、`writeFactCorrect`、`writeNote`、`writeTask`、`writeTaskComplete`                                                                        | 业务写 + 审计 + 用量塞进同一个 `db.batch`，失败整批回滚           |
| 提议  | 2  | `proposeRuleChange`、`proposeTaskComplete`                                                                                                         | 不立即生效，走 `pi_pending_action`，人工确认后生效，TTL 14 天   |

### 2.3 执行器白名单（另一条装配）

`executorToolset(context)`（`tools/registry.ts:144-152`）返回 5 个工具：`timeNow`、`taskList`、`writeTask`、`writeTaskUpdate`、`writeTaskComplete`。它**不进 registry**，由 `providers.ts:482` 的 `createExecutorRunner` 直接取用，走手写 toolCall 循环；复用同一批 builder，但 `execute` 只能用 `args`（`api`/`context` 传桩）。

越权工具（`writeFact` / `writeNote` / `proposeRuleChange` / `proposeTaskComplete` / `catalog*` / `factSearch` / `noteSearch`）刻意不给——cron 无人监督跑，最小权限。

### 2.4 账号隔离

`ownerUserId` 经 `PiAssistant.claimOwner()`（`:97-105`）固化进 `PiToolContext` 闭包，**21 个工具的参数 schema 里出现 0 次**，模型无法通过参数越权读写别的账号。`tests/unit/pi-tools-registry.test.ts:58-67` 逐工具断言这一点。

## 3. 模型装配与四条消费路径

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

### 3.1 物理通道（`ai-transport.ts:23-35`）

| `PI_CLOUDFLARE_API_TOKEN` | `MICROFEED_CLOUDFLARE_ACCOUNT_ID` | 结果                       |
| ------------------------- | --------------------------------- | ------------------------ |
| 空                         | 任意                                | `binding`（`env.AI`），生产默认 |
| 非空                        | 非空                                | `REST`（公网 + Bearer）      |
| 非空                        | 空                                 | 抛 500，配置矛盾               |

不能同时传 binding 与 `{accountId, apiToken}` 两份 settings，否则 REST 永不生效。

### 3.2 `buildModels`（`providers.ts:161-197`）

1. `createModels({credentials: createDbCredentialStore(db, env)})`，密钥从 D1 密文解出，本文件与 store 都不落明文。
2. 注册 Workers AI（固定第 1 顺位）。
3. 读 `pi_ai_provider` 启用行，按 `priority ASC, id ASC`；按 `(base_url, model_id)` 去重，避免同一家多账号重复配置产生重复下拉项。
4. 坏行跳过不抛：`base_url` 非 https / key 密文缺失 / 密文不可解。fail-closed 边界是「不把空或坏 key 发给上游」。

### 3.3 `callWithFallback`（`providers.ts:340-391`）

| 上游返回                     | 处理                                                 |
| ------------------------ | -------------------------------------------------- |
| 429 / 5xx / 超时（无 status） | 切下一家                                               |
| 400 / 401 / 403 及其它 4xx  | 立即抛，不切                                             |
| 其它 5xx（501 等）、未知错误       | 保守不切（可能已在别处扣费）                                     |
| 全部失败                     | 502 `errors.pi.allProvidersFailed`，reason 聚合每家失败信息 |

切换前把失败原因写进该 provider 行的 `last_error`。循环上限 = 启用 provider 数，不无限重试。

### 3.4 四条消费路径

| 路径               | 入口                                                | 工具 | system prompt              | 备注                                                               |
| ---------------- | ------------------------------------------------- | -- | -------------------------- | ---------------------------------------------------------------- |
| ① 对话             | `PiAssistant.submitPrompt`（`:190-211`）            | 21 | `SYSTEM_PROMPT`（经 section） | 可会话内 `setModel`；自动偏好切第三方                                         |
| ② `agent_prompt` | `createAgentPromptRunner`（`providers.ts:397-420`） | 0  | 无                          | `rule.message` 作 user 消息；只输出 text block；摘要写 `pi_rule_run.result` |
| ③ `executor`     | `createExecutorRunner`（`:469-537`）                | 5  | `EXECUTOR_SYSTEM_PROMPT`   | 指令来自 `task.description`（ADR-0094），规则 message 不发给 AI；跑成功即标完成      |
| ④ `digest`       | cron 聚合                                           | —  | —                          | 不调 AI                                                            |

### 3.5 配额

Workers AI 免费 10,000 Neurons/天（UTC 00:00 重置），推理限速 300 rpm，`maxTurns=12`，提示词上限 `PI_PROMPT_MAX_LENGTH=8000` 字符。旧文档按 19 工具口径测算 83–217 轮/天；实际 21 工具的 schema token 数**未实测**（`docs/pi/deploy-verify.md` §4 标为缺数据）。实际请求速率 0.1507 次/分 vs 300 rpm，余量 1,991 倍——配额先于限速成为瓶颈。

## 4. 三段提示词

| # | 名称                       | 位置                     | 注入方式                                                             | 内容                                                    |
| - | ------------------------ | ---------------------- | ---------------------------------------------------------------- | ----------------------------------------------------- |
| ① | `SYSTEM_PROMPT`          | `tools/registry.ts:86-100` | `section("pi-system", () => SYSTEM_PROMPT)` → registry → Harness | 21 工具清单、写库策略、提醒确认流程、中文短关键词检索、时间口径                     |
| ② | `EXECUTOR_SYSTEM_PROMPT` | `providers.ts:540-548` | `models.complete({systemPrompt})`，手写循环                           | 任务域工具说明、最小权限、干活顺序（先 `taskList` 读状态）                   |
| ③ | 规则 message               | `providers.ts:397-420` | 无 system prompt，直接作 user 消息                                      | `rule.message` 或 `rule.name`，2000 字符上限（存库约束），AI 输出无上限 |

**时间口径（① 中）**：涉及 `writeTask.dueAt`、`once` 提醒、理解「今天 / 明天 / 早上 8 点」都必须先调 `timeNow` 拿日期与时区偏移，不凭记忆猜；落库一律 UTC（`Asia/Shanghai` 本地时间减 8 小时）。

**多人格 agent 的限制**：SDK 的 per-conversation `instructions`（`AgentState.instructions`）本仓 0 处使用，三段提示词全部写死在常量。若要做多人格切换，需新增 `defineExtension`（各自带 `section` 人设 + 工具子集）并按会话 `configure()`，属于开发任务，走开工前置门。

## 5. 待同步的陈旧口径

1. `docs/pi/index.md:16,58,133` 与本文件之外的多篇文档仍写 19 工具，源码实际 21。
2. `docs/novel-cms/adr/0090-pi-executor-deterministic-criteria.md:115` 等仍写执行器 4 工具，实际 5。
3. `providers.ts:544-545` 的 `EXECUTOR_SYSTEM_PROMPT` 仍写「没有任何能标完成或提议完成的工具」，与白名单持有 `writeTaskComplete` 矛盾；`docs/plan/2026-11-22-pi-rule-executor-phase2.md:246` 已记载应改未改。

## 相关

- 模块总览：`docs/pi/index.md`
- 工具与扩展新增 runbook：`docs/pi/add-tools-and-extensions.md`
- 部署验证清单：`docs/pi/deploy-verify.md`
- 技术规范：`.tasks/2026-11-09-pi-ai-module-spec.md`
