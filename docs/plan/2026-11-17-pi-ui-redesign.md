# 功能：Pi 模块 9 个 tab UI 重构（参照 talorys 形态 + 项目组件风格）

- **状态**：📋规划中
- **日期**：2026-11-17
- **触发**：用户指出 Pi 模块所有页面 UI 都不对；参照 `D:\git\AiCode\talorys` 的对话/记忆/任务/笔记/定时提醒功能，但保持 microfeed 项目风格，优先用项目 UI 组合或按项目风格建组件。

## 共识决策（10 条，grill-with-docs 逐条确认）

| # | 决策项 | 结论 |
|---|---|---|
| 1 | 改造性质 | 观感 + 组件都重做；数据接口与业务逻辑不动 |
| 2 | 范围 | 9 个 tab 全做：5 个对齐 talorys，另 4 个（审计/待确认/提供商/用量）按同风格 + 项目组件设计 |
| 3 | 布局壳 | 保留 `AdminTreeNavLayout`；Chat/Notes 在右栏内做局部两栏（列表 + 主区） |
| 4 | 组件底座 | 优先复用 `ui/` + `admin/shared/` 现成件；只新建真缺的少量原语（Badge/EmptyState/PageHeader/状态 Tabs），按项目 shadcn token 写，不搬 talorys 色值 |
| 5 | 配色 | 保持 microfeed 灰蓝 + `#19b7fa`；只借鉴布局/形态/间距/圆角/图标 |
| 6 | 功能边界 | 纯前端派生（状态 tabs/徽章/相对时间/Markdown 只读/启用分组）全做；只砍 2 项需新端点的：改任务 priority、会话重命名/删除 |
| 7 | 术语 | 沿用「规则/规则提醒」= `PiRule`，三种 kind 用 Badge 区分；不动数据模型/i18n 键 |
| 8 | 验收 | 三项全做：CDP 截图 9 tab + typecheck/i18n:check + 受影响单测 |
| 9 | 流式 | 纯前端打字机（轮询拿完整文本后逐字播放），不动后端；准流式不碰 |
| 10 | 文档 | 本文件 + `featureList.md` 加一行；不建 CONTEXT.md、不写 ADR |

## 术语表（本项目通用语言，写此处不另建 CONTEXT.md）

- **规则 / 规则提醒** = `PiRule`，`kind` 为 `reminder`/`digest`/`agent_prompt` 三类。_Avoid_: 自动化（talorys 用词，本项目不用）、定时提醒（口语，与 agent_prompt 语义不符）。
- **会话** = `PiSessionAdmin`，一次对话对应一个 Pi Durable Object。
- **事实** = `PiFact`，Pi 的长期记忆条目，状态 `active`/`historical`/`uncertain`。
- **笔记** = `PiNote`，按 `projectKey` 分组的 Markdown 文本。
- **任务** = `PiTask`，状态 `open`/`done`。
- **条目** = `PiEntry`，会话 transcript 中一条消息（role 为 user/assistant/tool/system）。

## 落点

- 层级：`src/components/admin/pi/`（9 个 tab + PiApp）+ `src/components/ui/`（新建少量原语）+ `src/shared/i18n/{zh-CN,en}.ts`（如需新文案键）。
- 分层约束：纯 UI 层改动，组件只读 `src/shared/Pi.ts` 类型与 `ADMIN_URLS`，不 import server；符合 AGENTS.md §3 三条铁律（server 不 import client、React 不 import server、shared 中立）。
- 是否新增模块：否。复用既有 Pi 模块。

## 查重与扩展点

- 既有实现：`src/components/admin/pi/` 11 个文件已全量探查。当前 9 个 tab 中 8 个只用了 `Button` 一个 UI 组件，`PiUsageTab` 一个都没用，全部手写 Tailwind + 原生 `<input>/<textarea>/<div>`。
- 可复用组件（探查确认）：
  - `src/components/ui/`：button / card / input / textarea / label / select 类（combobox） / switch / dialog / dropdown-menu / separator / skeleton / tooltip / field 等 17 个。
  - `src/components/admin/shared/`：`AdminInput` / `AdminSelect` / `AdminDialog` / `AdminSwitch` / `AdminTextarea` / `AdminSectionCard` / `AdminCollectionState`（Loading/Error）/ `AdminMarkdownEditor` / `AdminTreeNavLayout` 等。Pi 目前仅用了 `AdminTreeNavLayout`。
- 新建原语（项目缺、talorys 有）：`Badge`、`EmptyState`、`PageHeader`、状态 `Tabs`。落 `src/components/ui/`，按项目 shadcn token（`bg-card`/`bg-muted`/`primary`/`border` 等）写，不引入 talorys 的 oklch 色值。
- 对应扩展点：仅「改 UI 组件」，不涉及加权限码/加端点/加 D1 迁移。不触发 `AdminPageGuards.ts` 登记（页面已存在）。

## 影响面

### 逐 tab 改造清单（9 个）

| tab | 文件 | 现状 | 改造后形态（参照 talorys + 项目组件） |
|---|---|---|---|
| 对话 | `PiChatTab.tsx` | 单区：标题 + 消息气泡 + textarea + 发送钮；2s 轮询 | **局部两栏**：左会话列表（搜索 + 相对时间 + 新建，砍重命名/删除）+ 右消息区。气泡改圆角（user 右 `rounded-2xl rounded-br-md bg-primary/10`，assistant 左带 Bot 图标 + `bg-muted`）。Composer 用圆角容器 + textarea 自动增高 + ArrowUp 发送钮。busy 且无文本时 3 点脉冲思考动画。**纯前端打字机**：拿到完整 `entry.text` 后按 20ms/字逐字播放。turn_limit 提示条、应用默认模型按钮保留 |
| 记忆 | `PiMemoryTab.tsx` | 单列堆叠：新建 textarea + 搜索 + current/uncertain/historical 分段 + 冲突评审 | `PageHeader` + 状态 `Tabs`（All/Current/Historical/Needs review，用 `PiFact.status` 派生）+ 搜索框（带 Search 图标）+ 按 `category` 分组的 `divide-y` 列表。新建/纠错改 `AdminDialog`。冲突评审卡保留 4 动作，改 `Badge` 标注关系 |
| 笔记 | `PiNotesTab.tsx` | 单列：新建 + 搜索 + 按 projectKey 分组卡片 + `<pre>` 正文 | **局部两栏**：左笔记列表（标题 + 内容预览 + 相对时间，搜索）+ 右编辑器。正文用 `AdminMarkdownEditor`（只读预览用 Markdown 渲染）。新建/追加改 `AdminDialog` |
| 任务 | `PiTaskTab.tsx` | 新建三输入 + open/done 两段列表 | `PageHeader` + 状态 `Tabs`（Today/Upcoming/Completed，用 `status`/`dueAt` 派生）+ 快速添加行。任务行改圆形勾选（lucide Circle/CheckCircle2）+ 标题 + 元信息行 + 优先级 `Badge`。**砍改 priority（无端点）**，priority 只读展示 |
| 规则（定时提醒） | `PiRuleTab.tsx` | 三输入 + 规则列表 + 最近执行 | 参照 talorys Automations：`PageHeader` + UPCOMING 横排卡（`nextRunAt`）+ 规则列表（启用/停用按 `enabled` 分组，Switch 启停，kind 用 `Badge`）+ 最近执行（状态 Badge）。立即执行/删除保留 |
| 审计日志 | `PiAuditTab.tsx` | 两个原生 select 筛选 + 日志卡（before/after 并排） | 筛选改 `AdminSelect`，日志行 `divide-y` 列表 + flag/source `Badge`，非 normal 行保留边框警示。keyset 分页保留 |
| 规则待确认 | `PiPendingActionsTab.tsx` | 顶部提示 + 待确认卡 + 确认/取消 | 卡片改 `Card` + 状态 `Badge` + 预览区 `bg-muted` 圆角框，动作按钮保留。409 三态文案保留 |
| AI 提供商 | `PiProviderTab.tsx` | 内联表单（6 字段）+ 列表 | 新建/编辑表单收进 `AdminDialog`，列表卡改 `Card` + enabled `Badge` + lastError 警示。密钥只按名引用（延续现状，表单不含密钥值） |
| 用量 | `PiUsageTab.tsx` | 两个 section + 指标格（无任何 UI 组件） | 指标改 `Card` + 数字突出排版；近 7 天用 `divide-y` 行或紧凑网格。404 空态用 `EmptyState` |

### 明确不做（决策 6，需新端点）

- 改任务 priority：`PiTask.priority` 只读展示为 Badge，不提供修改控件（无 PATCH 端点）。
- 会话重命名 / 删除：会话列表只读展示 `title`/`updatedAt`，不提供重命名/删除菜单（无对应端点；数据层 `deleting` 字段不暴露为 UI 动作）。

### 文件影响汇总

- 必改：`src/components/admin/pi/` 下 PiApp + 9 个 tab（10 文件）。
- 新增：`src/components/ui/` 下 Badge / EmptyState / PageHeader / 状态 Tabs（4 个组件文件，若 Tabs 已有可省）。
- 可能改：`src/shared/i18n/zh-CN.ts` 与 `en.ts`（仅当新增文案键；优先复用现有 `pi.*` 键，新 tabs 文案若缺失则中英同步补）。
- 不改：`src/server/**`、`src/pages/**/ajax/**`、`src/shared/Pi.ts`、迁移、权限码、`ADMIN_URLS`。
- API 规范真源见 `AGENTS.md` §3；本轮不动端点，无生成产物变更。
- D1 查询：无新增查询；沿用现有端点的查询，不涉及扫描行数变化。

## 上游隔离

- 新逻辑放新文件（`src/components/ui/` 新组件）与既有 Pi 组件文件内改动；上游文件只插行级改动。
- 架构决策：不写 ADR（UI 改造可逆、不 surprising）。术语记在本文件「术语表」节。

## 验证（决策 8）

- 门禁只由用户手动触发；测试只写不跑，不自行凑证据。
- 用户确认的三项验收：
  - [ ] CDP 真浏览器逐个访问 9 个 tab 截图（产出 9 张，检查风格一致性 + 打字机效果）
  - [ ] `yarn typecheck`（0 error）+ `yarn i18n:check`（中英键对齐）
  - [ ] 受影响单测（若新增可测组件逻辑）
- 自验：只读方式检查新组件是否符合项目 token，不引入 talorys 色值。

## 完成记录

- **状态**：✅已完成（decision 8 用户勾选的三项验收全部执行，均为用户当场明确要求）
- 实际改动文件（13 tracked + 6 新增）：
  - 9 个 tab：`PiChatTab` / `PiMemoryTab` / `PiNotesTab` / `PiTaskTab` / `PiRuleTab` / `PiAuditTab` / `PiPendingActionsTab` / `PiProviderTab` / `PiUsageTab`
  - 工具/数据：`piFormat.ts`（新增 `formatPiRelative`）、新增 `piTypewriter.ts`（打字机纯逻辑）
  - 新增原语：`src/components/ui/{badge,empty-state,page-header,status-tabs}.tsx`
  - i18n：`zh-CN.ts` / `en.ts` 各 +23 键（状态 tabs / 分组 / 相对时间 / 思考态）
  - 文档：`featureList.md` +1 行、本 plan
  - 单测：新增 `tests/unit/pi-typewriter.test.ts`
  - `git diff --stat`：13 files changed, 1177 insertions(+), 526 deletions(-)；6 个新文件未计入该 stat
- 证据：
  - **CDP 真浏览器**：9 个 tab 逐个点击 + 截图，EXIT=0；截图在 `.agent-tmp/pi-ui-shots/{01-对话 … 09-用量}.png`（另含 `10-typewriter.png`）。DOM 文本断言确认新控件渲染（状态 Tabs、新建按钮、Badge、分组标题、对话气泡）。
  - **typecheck**：`yarn typecheck` → Result(1076 files): 0 errors, 0 warnings。
  - **i18n**：`yarn i18n:check` → `en/zh-CN 3065/3065`，i18n check passed。
  - **单测**：`yarn vitest run tests/unit/pi-typewriter.test.ts` → 12 passed (12)。
- 实现中修复的真实缺陷：打字机初版用 `useEffect([entries, revealed])` 建 ticker，`revealed` 每 25ms 变化导致 ticker 反复重建、与 2 秒轮询抢渲染，assistant 文本可能永久停在 0 字。改为 ref 驱动的单一稳定 interval（`entriesRef`/`revealedRef` 镜像 + `advanceReveal` 纯函数），并把空文本 assistant 占位记满不留待揭示。后端 state 端点经 CDP 诊断确认正常（prompt 201、busy 1→17s、assistant 数增长），排除后端因素。
- 结果：9 个 tab UI 全部按 talorys 形态 + 项目组件风格重做；保持 microfeed 配色；Chat/Notes 局部两栏、状态 Tabs、Badge、相对时间、Markdown 只读、对话框表单、打字机全部落地；未改任何后端端点/数据模型/i18n 既有键。
- 遗留：
  - 打字机端到端逐字动画未能在本环境用真 AI 后端稳定复现——本地模型连续多轮诊断后回复异常（busy 卡 22s+、回复截断 22 字）。打字机纯逻辑已由 12 个单测覆盖，CDP 已确认对话气泡正常渲染；部署环境模型稳定后可再看 `10-typewriter.png`。
  - 决策 6 明确不做的 2 项（改任务 priority、会话重命名/删除）保持只读展示/省略，未做。

> ⚠️ 状态标 ✅ 已完成前，上面「证据」必须有真实内容。没有证据 = 虚假报备，会被 `/process-log-audit` 抽查打回。
