\---  
title: 新增一个工具如何接入两级工具管理体系  
description: 逐步操作流程——从新建工具文件到工具自动出现在 tools 页与 agents 页可勾选清单，每一步精确到文件与行号。学习「怎么加」看这篇；为什么这么做看 agent-handbook.md，复制即填的立项骨架看 pi-tool-template.md。  
\---

> 归属：`docs/pi/` — 与 `agent-handbook.md`、`pi-tool-template.md` 同目录。  
> **三份分工**：
>
> - `agent-handbook.md` 第三/四篇讲「**为什么这么做**」（规范、RED LINE、装配原理）。
> - `pi-tool-template.md` 给「**复制即填的立项 plan 骨架**」（开工前置门用）。
> - **本文讲「一步一步怎么做」，精确到文件 + 行号**，供对照真实源码逐行学习接入流程。
>
> 行号基准：本文行号对应 2026-11-27 工作树（提交 `fe03135` + 工具外置配置改动，含 0229/0230、`headers` 声明二分、ADR-0104 配置清单强制完整）。后续改动仍会漂移，以 `src/server/pi/tools/registry.ts` 实际内容为准；跑 `yarn pi:config-check` 可随时验清单与工具集是否一致。

---

## 0. 先建立全局图景：一个工具要过哪几道门

一个新工具从「代码写完」到「助手真能调到」要经过两级管理。**关键认知：这两级管理是自动生效的，你不需要改任何页面、端点或迁移**——你只要把工具登记进代码里的几处名单，其余全部由现有机制推导出来。

```mermaid
flowchart TD
    A["代码登记：新建工具文件 + registry.ts 四处 + tools.ts barrel 导出"]
    B["第一级闸门：全局启用（/admin/pi/tools 页，pi_tool_registry 存启停位）"]
    C["第二级闸门：agent 勾选（/admin/pi/agents 页，写入 preset.toolNames）"]
    D["installPiTools 装配进 registry，助手真能调到"]
    A --> B
    B -->|"禁用的工具在此被过滤"| C
    C -->|"未勾选的不注册"| D
```

**两道过滤闸门**：

- **第一级闸门**在 `installPiTools`（`registry.ts:348-370`）：装配前读 `pi_tool_registry` 的禁用名单与配置门控集合（key/url/header），禁用的、以及配置不可用的工具不装进 registry，全站所有 agent（含默认助手）都见不到。
- **第二级闸门**在 `agent-switch.ts` 的 `resolveToolRegistrations`：某条 agent 预设只有勾选了的工具才会注册给它。

---

## 1. 第一步：新建工具文件

**位置**：`src/server/pi/tools/<分类>/<工具名>.ts`

`<分类>` 必须是这 6 个子目录之一（与 `PI_TOOL_CATEGORIES` 的 key 一一对应，见第 2 步）：

| 子目录         | 域     | 现有工具数       |
| ----------- | ----- | ----------- |
| `time/`     | 时间    | 1（`now.ts`） |
| `catalog/`  | 目录检索  | 7           |
| `memory/`   | 事实/笔记 | 7           |
| `task/`     | 任务    | 5           |
| `proposal/` | 提议    | 2           |
| `weather/`  | 天气    | 1（`current.ts`） |

> **真实案例**：`weather/current.ts`（天气工具）是第一个完整走本文流程接入的工具，并演示了**新增分类**这条更全的链路（普通新工具挂现有分类即可，不用动 `Pi.ts` 类型与 i18n；要开新域才需要，见 §2.3 与 §8）。

### 1.1 照着抄的范本

**带参数的典型范本**：`src/server/pi/tools/catalog/get-fang.ts`

```typescript
import {defineTool} from "@earendil-works/pi-durable";
import {obj, opt, str} from "@earendil-works/pi-schema";
import {AppError} from "@/shared/errors";
import type {PiToolContext} from "../shared";
import {all, LIST_LIMIT, prefixUpperBound, text} from "../shared";
import {PI_ERRORS} from "../../errors";

/** 按方名前缀或来源书名检索方剂。 */
export function catalogGetFangTool(context: PiToolContext) {   // ← 导出一个 builder 函数
  const {db} = context;                                        // ← 从闭包拿 db，参数 schema 里没有它
  return defineTool({
    name: "catalogGetFang",                                    // ← 名字，动作语义
    description: "按方名前缀或来源书名检索方剂（方名、组分、用法、原文）。",  // ← 写给模型看
    parameters: obj({
      namePrefix: opt(str({description: "方名前缀，走 fang_name 索引", minLength: 1, maxLength: 20})),
      bookLegacyId: opt(str({description: "来源书 legacy id", minLength: 1, maxLength: 64})),
    }),
    replay: "safe",                                            // ← 只读工具标 safe
    execute: async (args) => {
      if (!args.namePrefix && !args.bookLegacyId) {
        throw new AppError(PI_ERRORS.invalidInput, 400);       // ← fast-fail，不返回 error-shaped
      }
      const rows = await all(db, "SELECT ...", [...]);          // ← 首查在 execute 里，定义期不触库
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });
}
```

**逐字段说明**（详见 `agent-handbook.md` §4.2）：

- **`name`**：与第 2 步要登记进 `PI_TOOL_NAMES` 的名字**逐字一致**。用动作语义（`writeFact` 这类动词在前的写法，`factWrite` 这种名词在前的不用）。
- **`description`**：**写给模型看的**，描述模型何时该调它。不是给自己看的备注。
- **`parameters`**：用 `@earendil-works/pi-schema` 的 `obj`/`str`/`int`/`bool`/`oneOf`/`opt`。**禁 TypeBox**。**禁出现 `ownerUserId`**——账号隔离靠闭包，不靠参数（`shared.ts:40-44`）。
- **`replay: "safe"`**：只读工具标这个，表示重复调用安全。
- **`execute`**：真正的查询/写入逻辑。**定义期只闭包捕获 `db`，首查必须在 `execute()` 里**——这样 `piToolMeta()` 才能用空壳 context 安全取元数据（见第 3 步）。

### 1.2 读写三分法决定你要写哪种 execute

| 类型           | 标记                | execute 里要做什么                                                     |
| ------------ | ----------------- | ----------------------------------------------------------------- |
| **只读**（14 个） | `replay: "safe"`  | 只查库，`text()` 包结果返回                                                |
| **自动写**（6 个） | 无 `replay:"safe"` | 目标表写 + `auditAndUsage()` 塞进**同一个 `db.batch`**（`shared.ts:75-105`） |
| **提议**（2 个）  | 无                 | 写 `pi_pending_action`，等人在「规则待确认」确认                                |

自动写工具的共用尾部 `auditAndUsage`（`shared.ts:75-105`）：把 `prepareActionLog` + `prepareUsage` 两条写塞进同一个 batch，任一步失败整批回滚。范本见 `memory/write-fact.ts`。

### 1.3 无参工具的特例

`time/now.ts` 是**唯一不接 context** 的工具（`:15`，`timeNowTool()` 无参数）——无参工具不需要 db/owner。新增工具几乎都带参数、都要接 `context`，照 `get-fang.ts` 抄即可。

---

## 2. 第二步：在 registry.ts 登记四处

这是**最容易漏、漏了会当场报错**的一步。`src/server/pi/tools/registry.ts` 里必须改 3 个地方。

### 2.1 import builder（文件顶部，`:18-54`）

在 import 区加一行，指向你新建的工具文件：

```typescript
import {catalogGetFangTool} from "./catalog/get-fang";   // 范例，按你的分类/名字改
```

现有 23 个 builder 的 import 在 `:18-54`。

### 2.2 加进 `PI_TOOL_NAMES`（`:60-83`）

这是**对话工具名单的单一真源**（当前 22 个）。把你的新工具名加进数组：

```typescript
export const PI_TOOL_NAMES = [
  "timeNow",
  // ...现有 20 个...
  "proposeTaskComplete",
  "yourNewTool",        // ← 加在这里，名字与工具文件 name 逐字一致
] as const;
```

**为什么必须加**：这份名单是后面所有机制的真源——白名单校验（`agent-preset-handlers.ts` 的 preset schema）、tools 页元数据（`piToolMeta`）、分类自检都从它推导。漏加 = 工具在整个管理体系里不存在。

### 2.3 归入 `PI_TOOL_CATEGORIES`（`:182-214`）

把新工具名归到对应分类的 `names` 数组：

```typescript
export const PI_TOOL_CATEGORIES = [
  {key: "time", names: ["timeNow"]},
  {key: "catalog", names: ["catalogSearchBooks", /* ... */, "yourNewTool"]},  // ← 归到对的类
  // ...
] as const satisfies readonly {key: PiToolCategory; names: readonly string[]}[];
```

**这一步漏不得，且漏了会当场炸**：`:178` 的 `assertCategoriesCoverAllTools()`（`:162-176`）在**模块加载时**就自检「`PI_TOOL_CATEGORIES` 归类的工具集合 == `PI_TOOL_NAMES`，不重不漏」。你加了 `PI_TOOL_NAMES` 却忘了归类，**首次加载就抛错**：

```
PI_TOOL_CATEGORIES 与 PI_TOOL_NAMES 不一致：未归类 [yourNewTool]，...
```

这个自检是刻意的——杜绝「加了工具但分类清单漂移、管理页分组少一块」的静默 bug。

#### 新增分类（挂现有分类不够用时）

如果你的新工具不属于任何现有分类，要多改 3 处（天气工具 `weatherCurrent` 就是这么做的）：

1. **`src/shared/Pi.ts:986`** — `PiToolCategory` 联合类型加字面量（`| "weather"`）。这是分类的真源，`PI_TOOL_CATEGORIES` 用 `satisfies` 约束它，漏改这里 tsc 直接报错。
2. **`registry.ts` 的 `PI_TOOL_CATEGORIES`** — 加一整个新分类对象 `{key: "weather", names: ["weatherCurrent"]}`，不只是往现有 `names` 里塞。
3. **i18n 两份** — `zh-CN.ts` 与 `en.ts` 各补分类展示名键 `pi.tools.category.<key>`（`zh-CN.ts:2901-2908`、`en.ts:2924-2931` 的 `category` 对象里加 `weather: "天气"` / `weather: "Weather"`）。漏了 i18n 键，管理页分组标题会显示成原始 key `weather`。

> 普通新工具**不用走这三步**——挂进现有分类的 `names` 数组即可。只有开一个全新的域（天气相对书目/记忆/任务都是新域）才需要新增分类。

### 2.4 在工具文件末尾挂 `.config`（ADR-0105 D2，三属性必填见 ADR-0106）

配置声明**不再写在 registry.ts 的清单里**——清单由 builder 派生。你在第 2.1 步建的工具文件末尾加一行，**三个属性都写出来**：

```typescript
// 不调外部服务：三类全关，也必须三个键都写
yourNewTool.config = {key: false, url: false, headers: false};

// 调外部服务时按真消费的那几类开 true / "optional" / "required"（详见 §7.5）：
// yourNewTool.config = {key: true, url: true, headers: "optional"};
```

**这行不能省、三个键也不能省，漏了三处同时报错**：类型 `BuilderWithConfig.config` 必需且三字段全部必填，漏挂漏写 tsc 报「属性缺失」；`registry.ts` 装载自检 `assertEveryBuilderHasConfig()` 在 import 期抛「工具 builder 的 config 声明不合规：<工具名>: 缺少 X」；`yarn pi:config-check` 报 PITOOLCFG-008（整行没挂）或 PITOOLCFG-009（三键缺项、键名或值写错）。开了哪类配置，工具源码就必须真读对应配置，否则 PITOOLCFG-004 报错。

### 2.5 （仅当工具也要给执行器用）加进 `PI_EXECUTOR_TOOL_NAMES`

`:151-157` 的执行器白名单（当前 5 个）只管后台 cron 自动执行路径。**绝大多数新工具不涉及这步**——执行器只管任务域。除非你的工具明确要给 cron 规则用，否则跳过。

---

## 3. 第三步：barrel 导出

**文件**：`src/server/pi/tools.ts`（纯 re-export barrel，`:13-19`）

> 注：barrel 只 re-export `registry.ts` 的几个聚合导出（`installPiTools`/`executorToolset` 等），**单个 builder 不走 barrel**——builder 直接被 `registry.ts` import（第 2.1 步）。所以这一步对「新增单个对话工具」通常**无需改动**，barrel 已覆盖。
>
> 只有当你新增的是**新的聚合入口**（比如再造一张 `CONVERSATION_BUILDERS` 级别的工具表）时，才需要在 barrel 补导出。普通新工具跳过这步。

---

## 4. 第四步：验证两级管理自动生效

做到这里，**不需要改任何页面、端点、迁移**，两级管理已经自动覆盖新工具。逐条对照确认：

### 4.1 第一级：tools 页自动出现

**机制**：`piToolMeta()`（`registry.ts:316-325`）用 **dummy context 逐个调 builder** 现算 name/description：

```typescript
export function piToolMeta(): PiToolMeta[] {
  const dummyContext: PiToolContext = {db: {} as PiDb, ownerUserId: ""};  // ← 空壳 context
  return buildConversationTools(dummyContext).map((tool) => ({
    name: tool.name,
    description: tool.description,
    category: CATEGORY_BY_TOOL_NAME.get(tool.name) as PiToolCategory,
    sharedWithExecutor: SHARED_WITH_EXECUTOR.has(tool.name),
  }));
}
```

因为你第 2.2 步把名字加进了 `PI_TOOL_NAMES`，而 `buildConversationTools()`（`registry.ts:450-495`）会装配所有 builder——**新工具自动出现在 `/admin/pi/tools` 列表**。它靠 builder 现算元数据，**不在管理页硬编码第二份名单**，所以没有「加工具还要改页面」这回事。

**配置卡片**（ADR-0104）：详情页固定有一张「连接配置」卡片。你在第 2.4 步登记了 `{}` 的工具显示「内置数据」徽章 + 说明；登记了 `url` / `key` / `headers` 的工具才显示对应输入项。

**启停位**：`pi_tool_registry` 表只存「哪些工具被禁用」（`tool-registry-store.ts` 的 `getDisabledToolNames`）。**库无行 = 默认全部启用**，所以新工具上线即启用，存量站点行为不变。

### 4.2 第二级：agents 页自动进可勾选清单

**机制**：`listAvailableTools`（`agent-preset-handlers.ts:97`）同样从 `piToolMeta()` 现算，再过滤掉禁用项——新工具自动进 `/admin/pi/agents` 编辑页的「可用工具」勾选清单。管理员勾选后写入该预设的 `toolNames`。

**写入校验白名单**：`assertToolNames`（`agent-preset-handlers.ts:67-75`）校验提交的工具名必须在 `ALLOWED_TOOL_NAMES`（`:62-65`）里：

```typescript
const ALLOWED_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...PI_TOOL_NAMES,          // ← 你加的名字自动包含
  ...PI_EXECUTOR_TOOL_NAMES,
]);
```

它由 `PI_TOOL_NAMES` 推导，**无需改**——你第 2.2 步加名字后，新工具自动通过校验。

### 4.3 装配：助手真能调到

管理员在 agents 页勾选后，会话装配时 `installPiTools`（`registry.ts:415-444`）先按第一级过滤禁用项（`:431-436`），再由 `resolveToolRegistrations`（`agent-switch.ts`）按该预设勾选的第二级清单注册。两条闸门都过，助手就能调到新工具。

---

## 5. 第五步：两个**不自动**的地方（ADR-0101 后）

两级管理对**普通预设**全自动，但有两处例外要手动处理：

### 5.1 默认助手：要手动勾一次

ADR-0101 把默认助手纳入第二级管理后，默认行不再「自动获得全部工具」。迁移 `0228_data_pi_default_agent_two_level.sql` 给存量默认行固化的是**当时 21 个工具的快照**。

**后果**：你新增第 22 个工具后，默认助手**不会自动获得它**——必须由管理员在 `/admin/pi/agents` 页勾选默认行、显式加上新工具并保存。

> 这是有意的取舍（ADR-0101 代价段）：两级模型下默认助手与普通预设走完全相同路径，不再有例外。代价就是新增工具后要多点一次勾选。

### 5.2 执行器：要单独改 `executorToolset`

执行器 cron 路径**完全不读 `PI_TOOL_NAMES`**，走固定的 `executorToolset`（`registry.ts:315-323`，5 个工具）。如果你的新工具要给后台自动执行规则用，必须：

1. 在 `PI_EXECUTOR_TOOL_NAMES`（`:151-157`）加名字（第 2.4 步）。
2. 在 `executorToolset()`（`:219-227`）的返回数组里加 builder 调用。

只改 `PI_TOOL_NAMES` 不会让执行器看到新工具——两条装配路径各走各的，互不污染。

---

## 6. 完整操作清单（照这个顺序做）

新增一个**对话**工具（最常见场景）：

- [ ] **① 新建文件** `src/server/pi/tools/<分类>/<名字>.ts`，照 `catalog/get-fang.ts` 写 `defineTool`（builder 导出、`name`/`description`/`parameters`/`execute`、只读标 `replay:"safe"`、写库走 `auditAndUsage` 同批 batch）。
- [ ] **② registry.ts 加 import**（`:18-54` 区）。
- [ ] **③ registry.ts 加进 `PI_TOOL_NAMES`**（`:60-83`）——名字逐字一致。
- [ ] **④ registry.ts 归入 `PI_TOOL_CATEGORIES`**（`:182-214`）——漏了首次加载 `assertCategoriesCoverAllTools()`（`:240`）就抛错。
- [ ] **⑤ 工具文件末尾挂 `.config`**——三个属性都写，不需要的写 `false`；漏挂漏写 tsc 报属性缺失、装载自检抛「config 声明不合规」、`yarn pi:config-check` 报 PITOOLCFG-008/009（ADR-0105 D2、ADR-0106）。
- [ ] **⑥ 验证**：跑 `yarn pi:config-check`，再起 dev 开 `/admin/pi/tools` 看新工具出现（配置卡片显示对应状态）、`/admin/pi/agents` 编辑页看它进可勾选清单。
- [ ] **⑦（可选）默认助手**：要在默认助手上用，去 agents 页勾选默认行加上它。
- [ ] **⑧（仅执行器工具）** 加 `PI_EXECUTOR_TOOL_NAMES` + `executorToolset`。
- [ ] **⑨ 走开工前置门**：`docs/plan/featureList.md` 加行 → 复制 `pi-tool-template.md` 建 plan → 交用户确认 → 进入执行（项目硬规则）。

---

## 7. 易错点速查

| 症状                                                       | 根因                                                             | 出错位置                                     |
| -------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------- |
| 首次加载就抛「PI_TOOL_CATEGORIES 与 PI_TOOL_NAMES 不一致：未归类 [...]」 | 加了 `PI_TOOL_NAMES` 忘了归 `PI_TOOL_CATEGORIES`                    | `registry.ts:240` 自检                     |
| `yarn typecheck` 报「属性缺失」/ 装载期抛「工具 builder 的 config 声明不合规：[工具名: 缺少 X]」 | 新建工具文件忘了挂 `.config`，或三个属性没写全 | 工具文件末尾 + `assertEveryBuilderHasConfig()` 自检 |
| 门禁报 PITOOLCFG-008「builder 缺少 .config = 声明」 | 整行 `.config` 都没挂（注释里写一句不算） | 工具文件末尾 |
| 门禁报 PITOOLCFG-009「缺少 key / url / headers」 | `.config` 漏写某个属性（`false` 也必须写出来） | 工具文件 `.config` 行 |
| 门禁报 PITOOLCFG-009「未定义键 / 值只能是 true / false」 | `.config` 里拼错键名（`keys`）或值写成 `"true"` / `1` / `headers: true` | 工具文件 `.config` 行 |
| 门禁报 PITOOLCFG-009「挂在 xxx 上，应挂在 yyy」 | `.config` 挂到了同文件另一个 builder 上 | 工具文件 `.config` 行 |
| 门禁报 PITOOLCFG-004「声明了 X，但源码里没有调用 read…」                    | 某类配置开了（`true` / 非 `false`）但工具没消费                                              | 工具文件 `execute`                          |
| 工具在 tools 页看不到                                           | 名字没加进 `PI_TOOL_NAMES`                                          | `registry.ts:60-83`                      |
| 工具在 agents 页可勾选清单看不到                                     | 同上（`listAvailableTools` 从 `piToolMeta` 现算，源头是 `PI_TOOL_NAMES`） | `registry.ts:60-83`                      |
| 提交预设时报 400 invalidInput                                  | 工具名不在 `ALLOWED_TOOL_NAMES`（= 没加进 `PI_TOOL_NAMES`）              | `agent-preset-handlers.ts:67-75`         |
| 默认助手看不到新工具                                               | ADR-0101 后默认行不自动获得，要手动勾                                        | `/admin/pi/agents` 页                     |
| 执行器看不到新工具                                                | 执行器走独立 `executorToolset`，不读 `PI_TOOL_NAMES`                    | `registry.ts:315-323`                    |
| `piToolMeta()` 取元数据触发库查询                                 | 工具在**定义期**就触库了                                                 | 工具文件 `execute` 外的代码——首查必须在 `execute()` 里 |

---

## 7.5 连接配置声明：三属性必填（ADR-0102 / ADR-0103 / ADR-0105 / ADR-0106）

声明写在**工具文件末尾**、挂在 builder 上；`PI_TOOL_CONFIG_REQUIREMENTS` 由 `CONVERSATION_BUILDERS` 的 `.config` 派生，不手写（ADR-0105 D2）。

```ts
// 内部数据工具（21 个）：三类都显式写 false —— 完全不读这三列
timeNowTool.config = {key: false, url: false, headers: false};

// 外部服务工具：按真消费的那几类开 true / "optional" / "required"
// src/server/pi/tools/weather/current.ts 末尾
weatherCurrentTool.config = {key: false, url: true, headers: "optional"};
```

三个键**一个都不能省**（ADR-0106）。`false` 是「明确不读」，漏写是「没说清」——可选字段形态下两者在派生层分不出来，管理页也就没法给每个子区一句确定的话。类型（`PiToolConfigRequirement` 三个字段全部必需）先拦一次，装载自检 `assertEveryBuilderHasConfig()` 与 PITOOLCFG-009 再各拦一次。

三条硬规则：

1. **三个键都写，不读的那类写 `false`**。漏写 → tsc 报「属性缺失」+ 装载自检抛「config 声明不合规」+ PITOOLCFG-009 报「缺少 X」。
2. **`.config` 必须挂在 `CONVERSATION_BUILDERS` 里登记的那个 builder 上**，挂到同文件的另一个 builder 上 TS 不报错但派生表读不到，PITOOLCFG-009 抓这一类。
3. **`true` 必须有消费端**。`key: true` 承诺 execute 里读 `resolvedKeys[TOOL_NAME]`、`url: true` 承诺读 `readToolBaseUrl`、`headers` 不等于 `false` 承诺读 `readToolRequestHeaders`。开了却没有消费点 → PITOOLCFG-004 报红。

### 三个属性的取值与后果

| 属性 | 存哪（`pi_tool_registry`） | `true` / 非 `false` | `false` |
|---|---|---|---|
| `key` | `api_key_cipher`（AES-GCM 密文）+ `api_key_hint`（末四位） | 需要外部密钥。装配期解密一次注入 `resolvedKeys`；密文缺或解不开 → **跳过该工具** | 不读该列，不参与解密，也不进键数恒等式 |
| `url` | `base_url`（明文，仅 https） | 端点可外置。execute 读库，空 → 回落 `ENDPOINT`；非空非 https → **跳过**（SSRF） | 不读该列，管理页填了也不生效 |
| `headers` | `headers_cipher`（`{名: 密文}` JSON，名字即键） | `"optional"`：缺 → 照常、坏 → **跳过**；`"required"`：缺或坏都 **跳过** | 不读该列，不发自定义头 |

**`key` —— 外部 API 密钥**

- 写 `true` 时：`installPiTools` 装配期解密**一次**，明文放进 `PiToolContext.resolvedKeys[工具名]`，之后每次 `execute` 直接取，不再解密（ADR-0105 D1）。DO 实例复用期间不会重复解密。
- 工具内怎么读：`const apiKey = resolvedKeys[TOOL_NAME];`，取不到（`undefined`）就 `throw AppError(PI_ERRORS.invalidInput, 401)`，禁把 `undefined` 拼进请求。
- 该写 `true`：OpenAI、高德、和风天气这类必须带 key 的服务。
- 该写 `false`：免密钥服务（Open-Meteo、公开 RSS）、纯内部数据工具。写了 `true` 却没有 `resolvedKeys[` 消费点 → PITOOLCFG-004 报红；即使绕过门禁，装配门控也会因为库里没有该工具的 `api_key_cipher` 把它跳过，工具从所有助手里消失。

**`url` —— 请求端点可外置**

- 写 `true` 时：管理员可以在页面把默认端点换掉（自建网关、代理、灰度环境），代码里必须有 `const ENDPOINT = "https://…"` 作为回落值。
- 工具内怎么读：每次 `execute` 都读一次库——`const stored = await readToolBaseUrl(db, TOOL_NAME); const endpoint = stored === null || stored === "" ? ENDPOINT : stored;`，然后用 `new URL(endpoint)` + `searchParams.set` 拼参。
- 该写 `true`：端点可能被替换的外部服务。
- 该写 `false`：纯内部数据查询（不联网，`base_url` 填了也没处用）。此时源码写**块注释占位** `ENDPOINT = ""` 声明「不连外部端点」——`astro/tsconfigs/strictest` 开了 `noUnusedLocals`，未引用的 `const ENDPOINT = ""` 会报 `TS6133`，故用注释占位；占位缺失与「漏写」不可区分，PITOOLCFG-010 报红。

**`ENDPOINT` —— 标准端点常量名（PITOOLCFG-010）**

- 端点常量一律叫 `ENDPOINT`，禁个性名（`OPEN_METEO_ENDPOINT`、`WEATHER_BASE_URL` 这类），每个工具同名、只值不同。
- 两种形态按 `url` 声明二选一，缺一即报，形态与声明不符也报（`url: true` 却写注释占位、`url: false` 却留代码态常量，都是矛盾）。

**`headers` —— 自定义请求头**

- 写 `"optional"` / `"required"` 时：目标服务需要的非标准头（网关鉴权、租户标识、灰度标记）。值是机密，逐值加密存。
- 工具内怎么读：`const headers = await readToolRequestHeaders(db, env, TOOL_NAME);` 返回可直接交给 `fetch` 的扁平对象，未配置是 `{}`。**每次 execute 都会解密一次**，与 key 的「装配期一次」不同。
- `optional` / `required` 的差别只在「缺了怎么办」：`optional` 是「填了更好」，`required` 是「没它跑不起来」。两者「填了却解不开」都跳过——配错的头会静默变成空头、请求照发只收到 401，fail-closed 更符合 fast-fail。
- 该写 `"optional"`：头是加分项。该写 `"required"`：头是前提。该写 `false`：不需要任何自定义头——此时 `headers_cipher` 里有残值也不读。

### 为什么天气工具是 `{key: false, url: true, headers: "optional"}`

`weatherCurrent` 走 Open-Meteo，该服务**免密钥**（`tools/weather/current.ts:12` 注释写明），所以 `key` 这一格只能写 `false`。写成 `true` 会同时触发三件事：

1. `yarn pi:config-check` 报 PITOOLCFG-004 红：`weather/current.ts` 里没有 `resolvedKeys[` 消费点，EXIT 1。
2. 装配门控把工具跳过：`resolveToolConfigs` 读 `api_key_cipher` 得到 NULL → 进 `unusable` → 天气工具从所有 agent 的工具集里消失（`registry.ts:365-377`）。
3. 管理页被迫要求管理员填一个服务端根本不校验的密钥。

「三属性齐全」说的是**三个键都要出现**，不是**三个都要开**：`key: false` 与 `url: true` 同样是合规声明。

**接入步骤**（在 §1~§4 之外）：

1. **挂 `.config`**：新增工具必须在工具文件末尾挂一行，**三个属性都写出来**，不需要的写 `false`。漏挂漏写被三处拦下：tsc（`BuilderWithConfig.config` 必需、三字段全部必填）、装载自检（`assertEveryBuilderHasConfig()` 校验三键齐全 + 值合法）、PITOOLCFG-009。开了哪一类，就必须在那类的消费点里真读——PITOOLCFG-004 判谎报（PITOOLCFG-008 兜「整行都没挂」）。
2. **声明 `ENDPOINT`**：与 `.config` 同一处——`url: true` 写代码行 `const ENDPOINT = "https://…"`；`url: false` 写块注释占位 `ENDPOINT = ""` 声明不连外部端点。端点常量名只能是 `ENDPOINT`，PITOOLCFG-010 守（缺形态、形态与 `url` 矛盾、个性名都报）。
3. **页面填写**：`/admin/pi/tools` 选中该工具，右栏「连接配置」卡片固定渲染「API 密钥 / 请求地址 / 自定义请求头」三个子区（22 个工具同构，PITOOLCFG-005 守），未声明该类的工具在对应子区标注「本工具不读取」。三个 POST 端点分别是 `ajax/pi/tools/[name]/key|url|headers`，handler 收明文立即处理：key 与每个 header 值走 AES-GCM 加密（`key-crypto.ts`，KEK 复用 `UPLOAD_SIGNING_KEY`）、url 走 `isSafePiProviderUrl` 校验 https 后明文存。**明文不落库/日志/响应**。header 写端点是**合并语义**（`{headers, remove}`）：没提交的名字原样保留，删除只能走 `remove`——值不回显，整组覆盖写会把没重填的旧头静默删掉。
4. **门控自动生效**：`installPiTools` 装配前调 `resolveToolConfigs`，按上表分流。配错不会拖垮其它工具——只跳过这一个。
5. **工具内消费**：`PiToolContext` 带 `db`、`ownerUserId`、`env`、`resolvedKeys`。
   - url：`const stored = await readToolBaseUrl(db, TOOL_NAME); const endpoint = stored === null || stored === "" ? ENDPOINT : stored;`
   - headers：`const headers = await readToolRequestHeaders(db, env, TOOL_NAME);` 返回可直接交给 `fetch` 的扁平对象，未配置是 `{}`。
   - key：`const apiKey = resolvedKeys[TOOL_NAME];`，缺失抛 401。明文由装配期一次性注入，execute 里**不再**调 `decryptProviderKey`。
   - 拼 query 用 `new URL(endpoint)` + `searchParams.set`，别用字符串拼 `?`——base_url 自带 query 时会拼出第二个 `?`。
6. **不得手填密文列**：不要直接改 `api_key_cipher` / `headers_cipher`——AES-GCM 三段 JSON 手写必失败，且门控 fail-closed 会跳过该工具。

> **开了就必须有消费端**：`yarn pi:config-check` 的 PITOOLCFG-004 会检查「`key` / `url` 为 `true`、`headers` 不为 `false` 的工具，源码里是否有对应消费」——key 查 `resolvedKeys[`（明文由装配期注入，execute 不再解密）、url 查 `readToolBaseUrl`、headers 查 `readToolRequestHeaders`。开了不消费会同时被门禁拦下、被装配门控跳过。

### 7.5.1 不漂移的五重保障

| 保障 | 何时生效 | 拦住什么 |
|---|---|---|
| `BuilderWithConfig.config` 类型 | 编辑器 / `yarn typecheck` | 漏挂 `.config`、漏写某个属性（三字段全部必需） |
| `assertEveryBuilderHasConfig()` 装载自检 | 模块加载 | 漏挂、`config` 被挂成非对象、三键缺项、值不合法（`"true"` / `1` / `headers: true`） |
| PITOOLCFG-008 | `yarn gate:subset`（第 7 项）、`yarn dev` 启动前 | 文件里没有 `.config =` 代码行（注释里写一句不算） |
| PITOOLCFG-009 | 同上 | 三键缺项、键名拼错（`keys`）、值写错、同一键重复声明、挂到同文件另一个 builder 上 |
| PITOOLCFG-004 | 同上 | 开了某类配置但源码没有对应消费端 |
| PITOOLCFG-010 | 同上 | `ENDPOINT` 标准常量缺失（`url: true` 无代码态真值 / `url: false` 无注释占位）、形态与 `url` 声明矛盾、用了个性端点名 |

当前 22 个工具里 21 个是 `{key: false, url: false, headers: false}`（纯内部 D1 读写）；只有 `weatherCurrent` 是 `{key: false, url: true, headers: "optional"}`（免密钥数据源，端点可外置、允许自定义头）。`key` 没有任何工具写 `true`，属于已建成但无使用方的能力（改造动机与验证见 `docs/plan/2026-11-27-pi-tool-key-management.md`，url/header 见 `docs/plan/2026-11-27-pi-tool-url-headers.md`，清单完整性见 `docs/novel-cms/adr/0104-pi-tool-config-requirements-completeness.md`，单次解密见 `docs/novel-cms/adr/0105-pi-tool-key-single-decrypt-context.md`，三属性必填见 `docs/novel-cms/adr/0106-pi-tool-config-three-required-attributes.md`）。

---

## 8. 真实案例：天气工具 `weatherCurrent` 接入全过程

`weatherCurrent`（2026-11-27 接入）是第一个完整走本文流程的工具，且演示了**新增分类**这条更全的链路。复盘它实际改了哪些文件、踩了什么，供对照。

### 8.1 改动清单（实际提交的文件）

| # | 文件 | 改动 | 对应本文步骤 |
|---|---|---|---|
| 1 | `src/server/pi/tools/weather/current.ts` | **新建**，`defineTool` 定义 `weatherCurrent`，调 Open-Meteo 免密钥 API | §1 |
| 2 | `src/server/pi/tools/registry.ts` | 加 import（`:26-48`）+ `PI_TOOL_NAMES` 加 `weatherCurrent`（`:53-76`）+ `PI_TOOL_CATEGORIES` 加整个 `weather` 分类（`:88-120`）+ `buildConversationTools` 加 builder 调用（`:269-287`）+ 文件头注释计数 22→23 | §2.1 §2.2 §2.3 |
| 3 | `src/shared/Pi.ts` | `PiToolCategory` 联合类型加 `| "weather"`（`:986`）+ 注释计数 22→23（`:1092`） | §2.3 新增分类 |
| 4 | `src/shared/i18n/zh-CN.ts` | `category` 对象加 `weather: "天气"`（`:2901-2908`） | §2.3 新增分类 |
| 5 | `src/shared/i18n/en.ts` | `category` 对象加 `weather: "Weather"`（`:2924-2931`） | §2.3 新增分类 |
| 6 | `tests/unit/pi-tools-registry.test.ts` | 同步硬编码断言 22→23（builder 名单 + `expected.size`） | §4 |
| 7 | `tests/unit/pi-agent-preset.test.ts` | 同步两处硬编码断言 22→23（`toHaveLength`） | §4 |
| 8 | 多文件注释 | `agent-preset-handlers.ts` / `PiAssistant.ts` / `tools.ts` / `tools/index.ts` / `agent-options.ts` / `PiToolsTab.tsx` 里的对话工具计数注释 21→22、唯一名 22→23 | 文档同步 |

### 8.2 数据源为什么选 Open-Meteo（免密钥）

`PiToolContext` 现在带 `db` + `ownerUserId` + `env`（`shared.ts`，`env` 是 ADR-0103 为解密自定义 header 才加的）。天气工具仍然不需要 `env`：

- **免密钥源（Open-Meteo）**：直接 `fetch`，零配置、零费用、无需注册。这是天气工具走的路。
- **需密钥源（如 OpenWeatherMap）**：要额外声明 `key` 并在 execute 里解密，多一份管理员配置负担，对「查当前天气」这种基础能力不划算。

外部 fetch 带 `AbortSignal.timeout`（照 `cloud-usage/CloudflareClient.ts:151` 惯例），超时/非 2xx 一律抛 `PI_ERRORS.invalidInput`，不返回 error-shaped（fast-fail）。

### 8.3 踩到的点（验证了本文的提醒）

- **硬编码计数断言**：加第 22 个对话工具后，`pi-tools-registry.test.ts:134` 与 `pi-agent-preset.test.ts:110/:115` 三处 `toBe(22)`/`toHaveLength(22)` 全红，逐个改成 23。这正是 §4 说的「测试可能需加/改断言」——**跑测试抓出来的，不是靠猜**。
- **新增分类比普通工具多 3 处**：`Pi.ts` 类型 + i18n 两份。漏 i18n 键不会报错，只会让管理页分组标题显示成原始 key `weather`——所以 §2.3b 把它列为独立一步。
- **`num` 是首个被用到的 pi-schema 数值构造器**：现有 21 个工具全用 `str`，天气经纬度第一次用 `num`（`pi-schema` 确认导出，`builders.d.ts:49`）。

### 8.4 验证结果

- `typecheck`：1174 文件 0 error。
- 受影响测试：`pi-tools-registry` / `pi-tool-registry` / `pi-agent-preset` / `pi-handlers` / `pi-i18n-keys` / worker `admin-menu` / `pi-endpoints-d1` 共 **99 passed**。
- `i18n:check`：3480/3480 中英对齐。

---

## 相关


- `agent-handbook.md` — 为什么这么做：§3.3 完整操作流程、§4 开发规范 RED LINE。
- `pi-tool-template.md` — 复制即填的立项 plan 骨架（开工前置门用）。
- `docs/plan/2026-11-26-pi-tool-registry-standalone-page.md` — 第一级 tools 页的立项设计。
- `docs/novel-cms/adr/0101-pi-default-agent-two-level-tools.md` — 默认助手纳入两级管理的决策。
- `docs/plan/2026-11-26-pi-default-agent-two-level-tools.md` — 迁移 0228 与代码改动明细。
