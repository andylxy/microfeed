---
title: Pi 工具与扩展立项模板
description: 加一个 Pi 工具或扩展时复制填写的一页式骨架——Pi 特有立项字段 + 可直接套用的工具文件代码骨架（只读版 / 写库版 / 带外部配置版）+ 三处接入清单 + 验证段。规范讲解见 agent-handbook.md 第四篇，本模板只做复制填写。
---

> 归属：`docs/pi/` — Pi 域专用骨架，与 `agent-handbook.md` 同目录。
> **分工**：`agent-handbook.md` 第三篇讲「为什么这么做」，本模板做「复制即填的骨架」。模板不重讲规范，只引用 handbook 锚点。
> 配套：加工具同样走项目**开工前置门**（`docs/plan/featureList.md` 加行 → 复制本模板建 plan → 交用户确认 → 进入执行）。
> 通用立项字段（落点 / 影响面 / 上游隔离）说明见 `docs/plan/feature-template.md`；本模板在其上补 Pi 特有维度。

下面是复制即填的立项 plan 骨架。三段工具代码骨架在本页其后单独给出，按场景套用。

```markdown
## 功能：<加 Pi 工具/扩展 — <工具名>>

- **状态**：规划中 / 进行中 / 已完成
- **日期**：YYYY-MM-DD

### Pi 场景与读写分类

- **场景**：A 对话工具（21 → 22）/ B 执行器工具（5 → 6）/ C 新扩展（defineExtension）
- **读写语义**：只读（标 `replay: "safe"`）/ 自动写（`auditAndUsage` 同批 `db.batch`）/ 提议（走 `pi_pending_action`）
- **能力目录**：<catalog / memory / task / proposal / time 之一；场景 C 写「新扩展文件」>
- **挂哪份名单**：场景 A → `PI_TOOL_NAMES`（`tools/registry.ts:50`，21）；场景 B → `PI_EXECUTOR_TOOL_NAMES`（`registry.ts:78`，5）；场景 C → 不进现有名单

### 工具契约

- **name**：<与名单逐字一致；动作语义，如 writeFact 非 factWrite>
- **description（写给模型）**：<模型何时该调它；> 8 字符；禁「给自己看的备注」式描述>
- **parameters**：<用 pi-schema 的 obj/str/int/bool/oneOf/opt；禁 TypeBox；枚举用 oneOf；**禁出现 ownerUserId**>
- **返回**：<`{output, details}`；output 给模型（短、人类可读，用 `text()`），details 给机器>

### 影响面（按场景勾选）

- [ ] 新建 `src/server/pi/tools/<能力目录>/<工具名 kebab>.ts`（一工具一文件，只导出一个 `xxxTool` builder）
- [ ] 工具文件末尾挂 `.config = {key: …, url: …, headers: …}`——**三个属性都要写**，不开的写 `false`（即 `{key: false, url: false, headers: false}`）；调外部服务套下方「带外部配置的工具骨架」
- [ ] `tools/registry.ts`：import builder + 名单追加 + tools 数组接入（场景 A：`installPiTools` 的 tools / 场景 B：`executorToolset`）
- [ ] system prompt：场景 A 补 `SYSTEM_PROMPT`（`registry.ts:86`）；场景 B 补 `EXECUTOR_SYSTEM_PROMPT`（`providers.ts:540`）；场景 B 的 toolCall 循环**不用改**（从 `executorToolset` 自动派生）
- [ ] 场景 C：新建 `defineExtension` + 在 `PiAssistant.ts:74-85` harness 工厂 `registry.install()`
- [ ] `tests/unit/pi-tools-registry.test.ts`：名单一致性断言 + （场景 B）越权工具 banned 列表 + 新 builder import
- [ ] 若变行为边界：先写 ADR（`docs/novel-cms/adr/`）再引用

### 工具文件代码骨架

- 只读工具 → 套下方「只读工具骨架」，标 `replay: "safe"`。
- 写库工具 → 套下方「写库工具骨架」，业务写 + `auditAndUsage` 同批 `db.batch`。
- 调外部服务的工具 → 套下方「带外部配置的工具骨架」。
- 场景 C（新扩展）无通用骨架，按 handbook §3.4 场景 C 四步做。

### 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`。自验用只读探针（`EXPLAIN QUERY PLAN`、行数、字节数）。
- [ ] 写出/更新 `pi-tools-registry.test.ts` 对应断言（不运行）
- [ ] 新增查询已跑 `EXPLAIN QUERY PLAN`（无全表扫描 / 无 `LIKE '%x%'`）
- [ ] `tsc --noEmit` 无 `TS1484` / `TS2307`（本地只读自验）

### 完成记录（做完后补，必须绑真实证据）

- 实际改动文件：<与「影响面」对一下；贴 `git diff --stat`>
- 证据（至少其一，禁止只写「已完成」）：`git diff --stat` / 门禁真实输出（须用户手动触发）/ commit hash
- 结果：<一句话结论>
- 遗留：<没有写「无」>

> ⚠️ 状态标 ✅ 前证据必须有真实内容；否则 `/process-log-audit` 抽查打回。
```

## 只读工具骨架

标 `replay: "safe"`，崩溃重跑安全；查询走 `tools/shared.ts:12` 正面清单表，名称检索走前缀区间，禁中缀通配。范式来源 `tools/catalog/get-fang.ts`。

```typescript
import {defineTool} from "@earendil-works/pi-durable";
import {obj, opt, str} from "@earendil-works/pi-schema";
import {AppError} from "@/shared/errors";
import type {PiToolContext} from "../shared";
import {all, LIST_LIMIT, prefixUpperBound, text} from "../shared";
import {PI_ERRORS} from "../../errors";

/** <一句话中文说明>。 */
export function <camel>Tool(context: PiToolContext) {
  const {db} = context;
  return defineTool({
    name: "<name>",
    description: "<写给模型：何时该调>",
    parameters: obj({
      // <字段>：str({description: "...", minLength: 1, maxLength: N})
    }),
    replay: "safe",
    execute: async (args) => {
      if (!args.<必填字段>) {
        throw new AppError(PI_ERRORS.invalidInput, 400);
      }
      // d1scan:ignore 走前缀区间（>= / <），不中缀通配。
      const rows = await all(db,
        "SELECT <列> FROM <正面清单表> " +
          "WHERE <name_col> >= ? AND <name_col> < ? AND deleted_at IS NULL " +
          "ORDER BY <name_col> LIMIT ?",
        [args.<字段>, prefixUpperBound(args.<字段>), LIST_LIMIT]);
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });
}

// 三属性必填（ADR-0106）：不开的那类写 false，不能省。删改后跑 yarn pi:config-check。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
<camel>Tool.config = {key: false, url: false, headers: false} as const;
```

## 写库工具骨架

业务写 + 审计 + 用量塞进**同一个 `db.batch`**，任一步失败整批回滚。范式来源 `tools/memory/write-fact.ts`。

```typescript
import {defineTool} from "@earendil-works/pi-durable";
import {obj, opt, str} from "@earendil-works/pi-schema";
import {randomShortUUID} from "@/shared/StringUtils";
import type {PiToolContext} from "../shared";
import {auditAndUsage, text} from "../shared";
import {nowIso} from "../../store";

/** <一句话中文说明>（记审计日志）。 */
export function <camel>Tool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "<name>",
    description: "<写给模型：何时该调>",
    parameters: obj({
      // <字段>
    }),
    execute: async (args) => {
      const id = randomShortUUID();
      const now = nowIso();
      const row = {/* <业务列> */};
      // 纯 INSERT（随机 id）：约束冲突时 D1 直接抛错，不存在 0 行写入的返回路径。
      await db.batch([
        db.prepare("INSERT INTO <pi_* 表> (...) VALUES (?, ?, ...)").bind(/* ... */),
        ...auditAndUsage(context, now, {
          tool: "<name>", targetTable: "<pi_* 表>", targetId: id, before: null, after: row,
        }),
      ]);
      return {output: text("<短确认语>（id=${id}）。"), details: {id}};
    },
  });
}

// 三属性必填（ADR-0106）：不开的那类写 false，不能省。删改后跑 yarn pi:config-check。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
<camel>Tool.config = {key: false, url: false, headers: false} as const;
```

两段骨架共同要点（违反即测试红或越权，详见 handbook 第四篇 RED LINE）：

- `PiToolContext` 用 `import type` 单独一行，与值 import 分开（`verbatimModuleSyntax`，违反报 `TS1484`）。
- 二级目录（`tools/<能力目录>/`）sibling 用 `../../`；一级（`shared.ts`/`registry.ts`）用 `../`（违反报 `TS2307`）。
- `ownerUserId` 只从 `context` 取，**不进参数 schema**（RED LINE #1）。
- 无效输入就地抛 `AppError`，禁捕获 fallback / mock / 返回 error-shaped 对象（RED LINE #4）。
- 并发二义（如旧行转历史）给 `guard`（`{sql, binds}`，范式 `shared.ts:36-38`）。
- `ENDPOINT` 是**标准端点常量名**（禁 `OPEN_METEO_ENDPOINT` 这类个性名，PITOOLCFG-010）：`url: true` 写代码行 `const ENDPOINT = "https://…"`；`url: false` 写块注释占位 `ENDPOINT = ""` 声明「不连外部端点」，两者缺一报红。

## 带外部配置的工具骨架

范式来源 `tools/weather/current.ts`。`.config` **三个属性都要写**（ADR-0106）：`false` 是「明确不读」，漏写是「没说清」，两者派生层分不出来。

| 属性 | 取值 | 含义 | 存哪列（`pi_tool_registry`） | 缺了 / 坏了 |
|---|---|---|---|---|
| `key` | `true` / `false` | `true` = 调这个服务要 API 密钥；`false` = 不读密钥 | `api_key_cipher` + `api_key_hint`（末四位） | 缺或解不开 → **跳过该工具** |
| `url` | `true` / `false` | `true` = 端点可外置，代码里必须有 `const ENDPOINT = "https://…"`；`false` = 端点写死（写注释占位 `ENDPOINT = ""`） | `base_url`（明文，仅 https） | 空 → 回落 `ENDPOINT`；非 https → **跳过** |
| `headers` | `"optional"` / `"required"` / `false` | 允许自定义请求头，`optional` 缺了照跑、`required` 缺了跳过；`false` = 不发自定义头 | `headers_cipher`（`{名: 密文}` JSON） | `optional` 缺 → 照常、坏 → **跳过**；`required` 缺或坏 → **跳过** |

- 内部数据工具写 `{key: false, url: false, headers: false}`。
- 开了哪一类就必须在 `execute` 里真读对应配置：`key` → `resolvedKeys[TOOL_NAME]`、`url` → `readToolBaseUrl`、`headers` → `readToolRequestHeaders`；只开不读由 PITOOLCFG-004 报红。

```typescript
import {defineTool} from "@earendil-works/pi-durable";
import {obj, opt, str} from "@earendil-works/pi-schema";
import {AppError} from "@/shared/errors";
import type {PiToolContext} from "../shared";
import {text} from "../shared";
import {PI_ERRORS} from "../../errors";
import {readToolBaseUrl, readToolRequestHeaders} from "../../tool-registry-store";

/** 要连的 url（默认值，db 未配置时用它）。 */
const ENDPOINT = "https://api.example.com/v1";
const TOOL_NAME = "<name>";
const REQUEST_TIMEOUT_MS = 8000;

export function <camel>Tool({db, env, resolvedKeys}: PiToolContext) {
  return defineTool({
    name: TOOL_NAME,
    description: "<写给模型：何时该调>",
    parameters: obj({/* <字段> */}),
    replay: "safe",
    execute: async (args) => {
      const stored = await readToolBaseUrl(db, TOOL_NAME);
      const endpoint = stored === null || stored === "" ? ENDPOINT : stored;
      const url = new URL(endpoint);
      url.searchParams.set("<参数名>", String(args.<字段>));
      const headers = await readToolRequestHeaders(db, env, TOOL_NAME);
      // key：装配时解密一次注入 resolvedKeys；缺失即 fast-fail，禁拼 undefined。
      const apiKey = resolvedKeys[TOOL_NAME];
      if (apiKey === undefined) throw new AppError(PI_ERRORS.invalidInput, 401);
      url.searchParams.set("apikey", apiKey);
      let response: Response;
      try {
        response = await fetch(url, {headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)});
      } catch {
        throw new AppError(PI_ERRORS.upstreamFailed, 502);
      }
      if (!response.ok) throw new AppError(PI_ERRORS.upstreamFailed, 502);
      return {output: text(JSON.stringify(await response.json()))};
    },
  });
}

// 三属性必填（ADR-0106）：不开的那类写 false，不能省。删改后跑 yarn pi:config-check。
<camel>Tool.config = {key: true, url: true, headers: "optional"};
```
