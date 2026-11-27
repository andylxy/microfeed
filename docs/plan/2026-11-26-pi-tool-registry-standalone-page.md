# Pi 工具全局启停管理（独立页）

**状态**：📋 规划中（待用户拍板三个分叉点 + 「进入执行」）
**日期**：2026-11-26
**范围**：只做**工具**（暂不处理技能 / 插件），在 `installPiTools` 装配前做全局启停，参照 `/admin/pi/base-persona/` 独立页范式。
**关联**：ADR-0096（agent 预设）/ ADR-0100（共享底座人设独立页）/ 拆页改动（0223 / 0224）

---

## 0. 背景与根因

用户在「底座人设拆独立页」后提出：工具、技能、插件是否也能这样独立管理——在设置里启用才加载到 agent，不启用则 agent 那边不出来、也不注册。

**现状（已查证）**：全局层面**没有**工具启停位。三层机制如下：

| 层 | 位置 | 现状 |
|---|---|---|
| 代码注册层 | `installPiTools`（`registry.ts:163`） | **无条件**装配全量 21 个对话工具，无 enabled 位 |
| agent 预设层 | `pi_agent_preset.toolNames` | 真「启用」发生在这里——每条预设勾工具子集 |
| 底座人设层 | `pi_agent_base_persona`（0223） | 只管人设文本，不管工具 |

用户描述的「不启用→agent 不出来、也不注册」**目前不成立**：工具只要在代码里，就一定装进 registry；预设勾不勾只决定该预设用不用，不决定工具是否注册。本功能要补的正是缺的**全局层**：在 `installPiTools` 装配前按库里的启停位过滤，禁用的工具不装进 registry，从而全站所有 agent（含默认助手）都见不到。

---

## 1. 已查证的关键事实

1. **工具元数据可静态提取，无需第二份名单**：pi-ai `Tool` 接口有 `name: string` + `description: string`（`pi-ai/dist/types.d.ts:545`）；每个 builder（如 `catalogGetBookTool`）定义期只闭包捕获 `db`、**不触库**。用 dummy context 调 builder 即可拿到 name+description，避免硬编码第二份名单造成双真源分叉。
2. **装配点唯一**：`installPiTools` 仅在 `PiAssistant.ts:105` 的 harness 工厂里调一次；每个新 DO 实例装配时读一次库即可生效。
3. **`clearAgent` 天然兼容**：还原走 `registeredTools()` = `registry.snapshot().tools()`（`PiAssistant.ts:325`），装配层过滤后禁用工具根本不在 snapshot 里，默认助手自动见不到。
4. **两处会挡禁用工具（边界分叉核心）**：
   - `resolveToolRegistrations`（`agent-switch.ts:54`）：预设 toolNames 映射不到 registry 里的工具即抛 400（fast-fail）。
   - `assertToolNames`（`agent-preset-handlers.ts:49`）：按 22 名单（对话 21 ∪ 执行器 5 去重 4）校验预设保存。
5. **执行器工具不走 registry**：`PI_EXECUTOR_TOOL_NAMES` 5 个由 `executorToolset`（`registry.ts:147`）直接装配，不进对话全量集。其中 `writeTaskUpdate` 仅执行器有。
6. **base-persona 范式七件套**：迁移（表+页面节点）/ store / handler / ajax 端点 / .astro 页 / Tab 组件 / AdminPageGuards 登记+菜单码+i18n。当前最大迁移号 **0224**（新表用 0225 起）。
7. **复用 agents 权限码**：底座页已确立惯例——不新增权限码、不建 code 叶子，复用 `content:pi-agents:read|manage`（仅超管，ADR-0097）。

---

## 2. 三个待拍板分叉点

### 分叉 ①：禁用工具后，引用它的 agent 预设 toolNames 如何表现？

**根因**：现状 `resolveToolRegistrations` 是 fast-fail（缺工具抛 400，禁静默丢工具——ADR-0096 删判据工具时立此规，防坏数据静默变成「工具全失」）。全局启停引入后，禁用工具会从 registry 消失，存量预设若还勾着它，映射必然失败。**fast-fail 原意（防退役工具静默丢）与全局启停（预期禁用工具不出现）在这条路径上直接冲突**，必须二选一。

| 方案 | 语义 | 改动 | 风险 |
|---|---|---|---|
| **i. resolve 时静默过滤** | 预设勾了禁用工具→切换时自动剔除该工具，其余照常 | 改 `resolveToolRegistrations`：缺工具从「抛 400」改「跳过」；需区分「禁用」（跳过）与「未知/退役」（仍抛 400） | 与 fast-fail 原意冲突：若工具名是**拼错的退役名**，也会被当禁用静默跳过，掩盖配置错误 |
| **ii. 保持 fast-fail 400** | 禁用前须先从所有预设移除该工具，否则切到该预设报错 | 不改 `resolveToolRegistrations`；禁用入口加前置校验（有预设引用则拒禁） | 禁用体验差：超管得先遍历每条预设手动摘工具；且默认助手行 toolNames 是全量，摘不干净 |
| **iii. 保存预设时联动摘除** | 禁用工具时，后端把所有预设 toolNames 里的该名字删掉 | 禁用 handler 里加一次批量 UPDATE | 禁用是全局动作却改了各预设数据，副作用隐蔽；预设记录与超管当初勾选不符 |

**建议：方案 i（resolve 时过滤）**。理由：对齐用户原话「不启用，agent 那边不出来」——禁用就该让引用它的预设自动少这个工具，而不是报错或逼人先摘。代价与局限：**须让「禁用」与「退役/拼错」可区分**，否则会重新引入 fast-fail 当初防的静默丢工具。做法：`resolveToolRegistrations` 过滤时只跳过「在 `pi_tool_registry` 里存在但 enabled=0」的名字，**不在名单里的未知名仍抛 400**——即把禁用名单传进映射函数做白名单判断，退役名依旧 fast-fail。这样既满足全局启停，又保留对拼错的防护。

**落记忆**：结论写入 `.workbuddy/memory/`（跨会话可查）。

---

### 分叉 ②：执行器工具（5 个）是否纳入全局禁用？

**根因**：执行器白名单（`executorToolset`）与对话全量集是两条装配路径。其中 `timeNow` / `taskList` / `writeTask` / `writeTaskComplete` 与对话工具同名，`writeTaskUpdate` 仅执行器有。禁用若只过滤 `installPiTools`，执行器仍照常拿到同名工具——同一个名字「对话禁用、执行器启用」，语义割裂。

| 方案 | 覆盖面 | 改动 | 风险 |
|---|---|---|---|
| **i. 只管对话 21 个** | `installPiTools` 过滤，执行器不动 | 表只种 21 行；过滤只在 `installPiTools` | 同名工具两路径状态可分裂（对话禁、执行器开），管理页需标注「此项不影响自动执行器」 |
| **ii. 对话+执行器都管** | `installPiTools` 与 `executorToolset` 都按库过滤 | 表种 22 行（含 writeTaskUpdate）；两装配器都读库过滤 | 改动面大：执行器是无人监督跑的 cron 路径，误禁 `writeTaskComplete` 会让规则跑完无法标完成（虽有 `completeTaskByRule` 兜底） |

**建议：方案 i（只管对话 21 个）**。理由：用户拍板范围是「工具在提交到 installPiTools 前管理」——明确指向对话全量集那条装配路径；执行器是独立的最小权限路径（ADR-0091），有自己的白名单语义，混进来会扩大改动面且动到无人监督的 cron 链路，风险不成比例。代价与局限：管理页须对 `timeNow`/`taskList`/`writeTask`/`writeTaskComplete` 这 4 个同名工具**标注「禁用仅影响对话助手，不影响自动执行器」**，避免超管误以为禁了就全站生效。

**落记忆**：同上。

---

### 分叉 ③：`timeNow` 等基础工具是否强制启用（不可禁用）？

**根因**：共享底座 `SYSTEM_PROMPT` 里有一条硬口径：「凡涉及时间……都必须先调取当前时间工具拿到今天日期与偏移，不要凭记忆猜日期」。`timeNow` 是时间口径的根基；禁了它，底座这句话会指向一个不存在的工具，agent 被要求调一个没有的工具。

| 方案 | timeNow | 改动 | 风险 |
|---|---|---|---|
| **i. 可禁用，无特例** | 与其他工具一致 | 无额外逻辑 | 禁 timeNow 后底座时间口径失效，agent 可能凭记忆猜日期 |
| **ii. timeNow 锁定不可禁** | 管理页置灰、后端拒禁 | toggle handler 加特例：`name='timeNow'` 拒 enabled=0 | 多一条硬编码特例；但保护了底座时间口径的一致性 |

**建议：方案 ii（timeNow 锁定不可禁）**。理由：底座人设（ADR-0100）明确把时间口径锚在 timeNow 上，禁用它会让底座文本自相矛盾，属于「全局启停」不该碰破的一致性底线。代价与局限：toggle handler 多一个 `name==='timeNow'` 特例分支；管理页 timeNow 行开关置灰 + 提示「时间口径根基，不可禁用」。其余 20 个工具照常可禁。

**落记忆**：同上。

---

## 3. 落地方案（待拍板后执行）

### 3.1 数据库（迁移 0225 schema + 0226 data 页面节点）

- **0225_schema_pi_tool_registry.sql**：建表
  ```sql
  CREATE TABLE pi_tool_registry (
    name TEXT PRIMARY KEY,          -- 工具名，对齐 PI_TOOL_NAMES
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );
  ```
  **只建表不插值**（对齐 0223 范式）：库无行时 `installPiTools` 回落「全部启用」，存量站点升级后行为不变。
- **0226_data_pi_tools_page.sql**：插 `page_pi_tools` 节点行挂 `group_pi`，`entry_code='content:pi-agents:read'`、`sort=12`（排在 base-persona 的 11 后）、`i18n_key='menu.item.pi_tools'`。`INSERT OR IGNORE` 可重放 + rollback 注释。

### 3.2 store（`src/server/pi/tool-registry-store.ts`，新增）

- `listToolRegistry(db)`：返回全量行（name + enabled）。
- `getEnabledToolNames(db)`：返回 `enabled=1` 的名字集合，供装配过滤。
- `setToolEnabled(db, name, enabled)`：UPSERT 单行启停位。
- **description 不存库**：展示时从 builder 现算（见 3.4），保持 SSOT——库只存启停位这一个真源。

### 3.3 装配过滤（`registry.ts` 的 `installPiTools`）

- 装配前读 `getEnabledToolNames(db)`；构建 `tools` 数组时按名字过滤，禁用的工具不进 `defineExtension`。
- `timeNow` 若拍板分叉③方案 ii：过滤时强制保留（或 store 层拒禁，二选一，落地时定）。
- 执行器 `executorToolset` 不动（分叉②方案 i）。

### 3.4 工具元数据导出（供管理页展示，避免双真源）

- 在 registry（或新 `tool-meta.ts`）导出 `piToolMeta()`：用 dummy context（`{db: {} as PiDb, ownerUserId: ""}`）逐个调 21 个 builder，返回 `[{name, description}]`。定义期不触库，安全。
- 管理页列表 = `piToolMeta()`（name+description）LEFT JOIN `pi_tool_registry.enabled`（库无行视为启用）。

### 3.5 handler + ajax 端点（复用 agents 码）

- `agent-preset-handlers.ts` 加 `listPiToolsHandler` / `togglePiToolHandler`。
- `assertToolNames`（分叉①方案 i）：保存预设仍按 22 名单校验（不改），禁用过滤延后到 resolve。
- `resolveToolRegistrations`（`agent-switch.ts`，分叉①方案 i）：加一个「禁用名集合」参数，缺工具时区分「禁用（跳过）」vs「未知（抛 400）」。
- 新增 `src/pages/[adminPath]/ajax/pi/tools.ts`：`GET`（守 read，返全量工具+启停位+description）/ `PATCH`（守 manage，改启停位；`timeNow` 拒禁）。

### 3.6 页面 + 侧栏 + 守卫 + i18n

- `src/pages/[adminPath]/pi/tools/index.astro`（守 `CONTENT_PI_AGENTS_READ`、`canManage`、`activeNavItem=PI_TOOLS`）。
- `src/components/admin/pi/PiToolsTab.tsx`（列表：工具名 + description + 启停开关；timeNow 置灰）。
- `AdminPageGuards.ts` 登记 `'pi/tools': CONTENT_PI_AGENTS_READ`。
- `Constants.ts` `ADMIN_MENU_CODES` 加 `PI_TOOLS: 'pi_tools'`。
- i18n（zh-CN + en）：`pi.tools.*` 命名空间 + `pageTitle.piTools` + `pageDocumentTitle.piTools` + `menu.item.pi_tools`。

### 3.7 测试（只写不跑，待门禁）

- `tests/unit/pi-tool-registry.test.ts`：store 读写 / 装配过滤 / timeNow 拒禁 / resolve 区分禁用 vs 未知。
- `tests/worker/admin-menu.test.ts`：`toEqual` Pi 段补 `PI_TOOLS`（现 11 子页→12）。
- `tests/unit/admin-page-guards.test.ts`：covers-every-guarded-page 双向自动覆盖（登记即过）。

---

## 4. 量化改动清单

| 类型 | 文件 | 改动 |
|---|---|---|
| 迁移 | `0225_schema_pi_tool_registry.sql` | 新增建表 |
| 迁移 | `0226_data_pi_tools_page.sql` | 新增页面节点 |
| store | `src/server/pi/tool-registry-store.ts` | 新增（~60 行） |
| 装配 | `src/server/pi/tools/registry.ts` | `installPiTools` 加过滤 + 导出 `piToolMeta` |
| 切换 | `src/server/pi/agent-switch.ts` | `resolveToolRegistrations` 加禁用过滤参数 |
| handler | `src/server/pi/agent-preset-handlers.ts` | 加 list/toggle handler |
| ajax | `src/pages/[adminPath]/ajax/pi/tools.ts` | 新增 GET/PATCH |
| 页面 | `src/pages/[adminPath]/pi/tools/index.astro` | 新增 |
| 组件 | `src/components/admin/pi/PiToolsTab.tsx` | 新增（~120 行） |
| 守卫 | `src/shared/AdminPageGuards.ts` | 登记 1 行 |
| 菜单码 | `src/shared/Constants.ts` | 加 `PI_TOOLS` |
| i18n | `src/shared/i18n/zh-CN.ts` + `en.ts` | 加 `pi.tools.*` + pageTitle×2 + menu.item |
| 测试 | `tests/unit/pi-tool-registry.test.ts` | 新增 |
| 测试 | `tests/worker/admin-menu.test.ts` | 补 PI_TOOLS 断言 |

**合计**：14 文件（新增 8、改动 6）。工作量约 **1~1.5 天**（含测试编写；门禁另计，由用户手动触发）。

---

## 5. 不在本期范围

- 技能（skills）、插件（extensions）的启停管理——用户明确「暂时不处理」。
- 执行器路径的启停（分叉②方案 i 锁定）。
- 工具 description 的在线编辑（只做启停，description 跟代码走）。

---

## 6. 后续决议：agents 页可用工具与 tools 页打通（2026-11-26 grill）

用户在 tools 页上线后提出三点：① `writeTaskUpdate` 为何不在 tools 页；② agents 页可用工具应按 tools 页启用来加载，不是无条件；③ agents 页可用工具按分类显示。经 `grill-with-docs` 逐项追问，五处拍板：

| # | 分叉 | 决议 | 理由 |
|---|---|---|---|
| 1 | `writeTaskUpdate` 去留 | **保持 21 个，两页都不出现** | 它只在执行器白名单、不在对话装配；若出现在 agents 页可勾选，切 agent 时 `resolveToolRegistrations` 找不到它且不在禁用名单 → fast-fail 400（`agent-switch.ts:79`）。 |
| 2 | agents 页可用工具数据源 | **后端合并**：`listAgentPresetsHandler` 下发 `availableTools`（name/description/category）+ `categoryOrder` | 与 tools 页同一真源（`piToolMeta` + `pi_tool_registry`）；agents 页只发 1 次 GET，无两次请求的加载/失败竞态。 |
| 3 | 分类展示形态 | **左树选分类 + 右栏 checkbox 多选**（C1） | 共享 `AdminGroupTree` 是单选树，零改动复用为导航；右栏自写多选，不改共享组件、不波及其他页面。 |
| 4 | 未启用工具在 agents 页的呈现 | **隐藏** | 与「全局启用关闭 = 任何 agent 都见不到」一致；存量预设里已勾的未启用工具名保持不变，`resolve` 阶段静默跳过，不会 400。 |
| 5 | 术语落位 | 写入根 `CONTEXT.md`「Pi 助手工具与装配」段 | 区分「全局启用」「执行器工具」「可用工具」与写入校验白名单，避免把 `availableTools` 读成后者。 |

**改动范围**：`agent-preset-handlers.ts`（可用工具合并下发）、`PiAgentsTab.tsx`（左树右多选）、`pi-agent-preset.test.ts`（3 例）、i18n zh/en（`pi.agents.toolsEmpty` / `selectCategory`，`toolsHint` 改文案）、`CONTEXT.md`（术语）。无迁移、无新权限码、无新端点。

**代价与局限**：`writeTaskUpdate` 仍不在 tools 页，超管无法从界面管理它的启停（它永远随执行器白名单启用，ADR-0091 口径）；左树导航需要点一次分类才看到该类工具，比平铺多一步点击。

---

## 7. 完成记录

- **实现状态**：代码就绪（工作树未提交）。
- **静态自验证据**（2026-11-26 14:41 后实测）：
  - `yarn typecheck`（types + astro check + tsc）：**0 error / 0 warning / 11 hints**（hints 来自既有测试文件的 `await` 无效提示，非本次改动）。
  - `yarn i18n:check`：**referenced keys 2781，en/zh-CN 3476/3476，passed**。
  - `npx eslint`（改动 7 个 ts/tsx 文件）：**0 输出 / 0 告警**。
  - `git diff --check`：**无 whitespace 错误**。
- **运行态证据（只读）**：dev server 在跑，`curl --noproxy '*'` 实测 `/admin/pi/agents/` 与 `/admin/pi/tools/` 均 **302**（未登录重定向，符合预期）。
- **未执行**：vitest 门禁（按项目规则测试只写不跑，待用户手动触发 `.microfeed-gate-subset`）；迁移 0225/0226 远端应用（deploy 自动）。
- **完成口径**：本功能是配置页，无数据迁移存量收敛要求；「代码就绪 + 静态自验通过」即达成代码侧完成，门禁通过由用户手动执行后另行标注。
