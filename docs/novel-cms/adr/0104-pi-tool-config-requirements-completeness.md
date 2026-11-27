# ADR-0104: Pi 工具连接配置清单强制完整

- **状态**：Accepted（2026-11-27）
- **依赖**：ADR-0102（工具密钥加密存表）、ADR-0103（工具 url / header 外置）
- **被 ADR-0106 修订**：`hasExternalToolConfig` 的判定从「键存不存在」改为「值开没开」（`key || url || headers !== false`）；清单形态也从「手写一行 `{}`」变为「builder 派生 + 三属性必填」
- **相关**：`src/server/pi/tools/registry.ts`、`src/components/admin/pi/PiToolsTab.tsx`、`scripts/check-pi-tool-config.ts`

## 背景

ADR-0102 / ADR-0103 把工具的 key、url、header 三类外部连接配置外置到 `pi_tool_registry`，并由 `PI_TOOL_CONFIG_REQUIREMENTS` 声明「哪个工具需要哪类配置」，装配门控与 `/admin/pi/tools` 详情页都读它。

当时清单类型是 `Record<string, …>` 且只写有需求的工具（实际只有 `weatherCurrent` 一行）。上线后暴露三个连带问题：

1. **管理页大面积留白**：22 个对话工具里 21 个走内部 D1、不调外部服务，但它们的三类配置区都不渲染，详情页只有名称、描述和启停按钮。用户看到的是「部分插件有 url 设置、部分没有」，无法判断是工具不需要，还是功能没做。
2. **key 管理不可见**：清单里没有任何工具声明 `key`，于是密钥输入框在任何工具上都不出现，看起来像密钥功能没实现。
3. **清单可静默漂移**：`Record<string, …>` 允许只登记一部分，新增工具忘记登记既不报错也不自检，该工具在管理页就是空白页；反过来删/改工具后清单里的残留名字也不会被发现。

根因是同一件事：**「哪些工具需要什么配置」靠可选的手写登记，而登记完整性没有任何机制保证**。`defineTool` 的 `ToolRegistration` 没有可挂元数据的字段，所以声明只能写在清单里，无法从工具定义自动派生。

## 决策

### D1 清单改为按工具名全集强制完整（Superseded by ADR-0105 D2）

> **2026-11-27 废止声明**：本条「手写清单作为真源」已被 ADR-0105 D2 取代——配置声明改为挂在工具文件的 builder 上，`PI_TOOL_CONFIG_REQUIREMENTS` 从 builder 派生。保留本条正文供追溯。

`PI_TOOL_CONFIG_REQUIREMENTS` 类型由 `Record<string, PiToolConfigRequirement>` 改为 `Record<PiToolName, PiToolConfigRequirement>`，其中 `PiToolName = (typeof PI_TOOL_NAMES)[number]`。每个对话工具必须占一行，无需外部配置的工具写 `{}`。少登记或登记了不存在的名字都由 tsc 直接报错。

选类型系统做主力保障（脚本只做兜底）：编译期就能拦住，且新增工具时 IDE 会立刻提示漏登记，比等到跑脚本更早。

### D2 装载期双向自检（Superseded by ADR-0105 D2）

> **2026-11-27 废止声明**：派生后本函数 `assertConfigRequirementsCoverAllTools()` 的 missing/unknown 恒为 0（检测力降级），保留作兜底；新的检测力由 `assertEveryBuilderHasConfig()`（22 次检查）+ PITOOLCFG-008 承担，详见 ADR-0105 D2。

`assertConfigRequirementsCoverAllTools()` 与已有的 `assertCategoriesCoverAllTools()` 同款范式，在模块加载时校验清单与 `PI_TOOL_NAMES` 双向一致。类型系统已覆盖正常路径，本函数兜的是绕过类型的情形（`as any` 注入、模块被整体替换）。

### D3 管理页统一呈现「连接配置」卡片（2026-11-27 用户纠正后定稿）

详情页固定渲染一张「连接配置」卡片，**22 个工具全部显示同构的 key / url / headers 三类输入位置**。初版按 `needsX` 条件隐藏内部工具的输入项、只留「内置数据」徽章 + 说明，用户明确判定这不算统一：「部分插件有 url 设置、部分没有」就是需求本身，不是可以靠文案解释的观感问题。

三类写端点对全部 22 个对话工具开放，未消费的工具填写后正常入库、运行时不读取；UI 用专属 hint 文案明确标注「提交后仅存储，不影响运行」。清单的 `needsX` 语义从「是否显示控件」改为「工具源码是否消费该配置」，只用于装配门控与状态标注。

### D3-b dev 启动补齐 DB 工具行

结构统一后新增数据完整性要求：`pi_tool_registry` 必须包含 22 个工具每人一行，四类配置字段无 NULL。`scripts/sync-pi-tool-config-db.ts` 在 `yarn manage dev` 的 `applyLocalMigrations` 之后、dev server 启动之前执行补齐（补行 20、补字段 88 的实测基线）。孤立列（如旧库遗留的 `headers_hint`）与名单外残留行只报告、不自动删，避免误删用户配置；删列需单独迁移。

### D4 服务端算 `hasExternalConfig` 下发

前端不自行做 `needsKey || needsUrl || needsHeaders` 的 or 判断，避免三类字段与「有没有配置」的判断散落两处、口径漂移。同时下发 `headersMode`（`"optional" | "required"`），让 UI 直接渲染「必需 / 可选」徽章，不在组件里比较字符串。

### D5 新增门禁并把关 dev 启动

`scripts/check-pi-tool-config.ts` 强制五条规则：

- **PITOOLCFG-001** 工具名单里的名字未登记 → 报错。
- **PITOOLCFG-002** 清单登记了名单之外的名字 → 报错。
- **PITOOLCFG-003** `piToolMeta()`（builder 全集）与 `PI_TOOL_NAMES` 不一致 → 报错。
- **PITOOLCFG-004** 声明了某类配置但工具源码里没有对应读取调用（`readToolBaseUrl` / `readToolKeyCipher` / `readToolRequestHeaders`）→ 报错。
- **PITOOLCFG-005** 管理页用 `needsKey` / `needsUrl` / `headersMode` 条件隐藏输入位置 → 报错。

规则 004 是类型系统管不到的部分，也是实践中最容易漏的：「声明了」不等于「有消费端」，缺消费端的声明会在管理页出现一个填了也不生效的输入框（本项目此前已在工具配置上踩过同类问题）。

门禁挂两个入口：`yarn gate:subset` 第 7 项（硬门禁）、`yarn dev` 前置（`dev` 脚本先跑它再起 dev server）。前者保证提交前发现，后者满足「每次启动 dev 扫一遍」的运行期望。

## 后果

**收益**：新增工具漏登记从「管理页静默空白」变成 tsc 报错 + 门禁报错双拦截；22 个工具都有同构的三类输入位置与明确的消费状态标注；声明与消费端脱节、控件被条件隐藏都会被门禁抓出；dev 启动把 DB 工具行补齐到 22 行（实测从 2 行补到 22 行、补字段 88 个）。

**代价**：新增一个对话工具必须同步在清单加一行 `{}`（一行成本，且 tsc 会提醒）；`yarn dev` 启动多约 1.5 秒（门禁脚本加载 registry 的时间）。

**不做的事**：没有尝试从工具源码自动推断配置需求（扫 `fetch` 判断是否需要 url 之类）。`fetch` 只能说明「发了外部请求」，推不出要不要 key、header 名是什么、端点是否该可配，自动推断出来的清单比手写更容易错，且错得隐蔽。

## 实施

- `src/server/pi/tools/registry.ts`：`PiToolName` 类型、`PiToolConfigRequirement` 接口、22 行完整清单、`piToolConfigRequirement()` 读取助手、`assertConfigRequirementsCoverAllTools()` 自检；门控遍历前先筛掉 `{}` 工具。
- `src/server/pi/agent-preset-handlers.ts`：列表下发新增 `hasExternalConfig`、`headersMode`；三处写入校验改用 `assertConversationToolName()`（22 个对话工具全放行）。
- `src/components/admin/pi/PiToolsTab.tsx`：22/22 工具全渲染 key/url/headers 输入位置；未消费工具有专属 hint 与「不读取」徽章。
- `src/shared/i18n/{zh-CN,en}.ts`：`configTitle` / `configInternalBadge` / `configInternalHint` / `keyInternalHint` / `urlInternalHint` / `headersInternalHint` / `headersUnusedBadge`。
- `scripts/check-pi-tool-config.ts`（新）+ `package.json` 的 `pi:config-check` 与 `dev` 前置 + `scripts/gate-subset.ts` 第 7 项；005 红→绿实证：临时加回 `{tool.needsKey && (` → 门禁退出码 1，还原后 0。
- `scripts/sync-pi-tool-config-db.ts`（新）+ `package.json` 的 `pi:config-db-sync` + `manage-cli/commands.ts` 在迁移后调用。
- `tests/unit/pi-tool-config.test.ts` / `pi-tool-key.test.ts` / `pi-tool-config-ui.test.ts` / `pi-tool-config-db-sync.test.ts`：清单完整性、全工具可写、UI 结构静态断言、DB 补齐与幂等。
