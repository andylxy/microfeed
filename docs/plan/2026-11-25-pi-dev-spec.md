# Pi agent 开发规范文档

## 功能：Pi agent 开发规范（`docs/pi/development-spec.md`）

- **状态**：✅ 已完成
- **日期**：2026-11-25

### 落点
- 层级：`docs/pi/`（文档；无源码改动）
- 分层约束：纯文档，不触 `src/`，不受 AGENTS.md §3 三条铁律约束
- 是否新增模块：否（`docs/pi/` 已存在，新增一个分册）

### 落点与查重
- **查重**：`docs/pi/` 现有两册——`architecture.md`（描述性：怎么跑）与 `add-tools-and-extensions.md`（操作性：怎么加）。两者都不承载「开发时必须遵守什么」的**规范性**内容；本册补这个空位，与两册互不重复、互相引用。
- **对应扩展点**：无（文档）；`docs/pi/index.md` 的「相关」段加一条链接。

### 影响面
- 新增 `docs/pi/development-spec.md`（12 节规范性约束）
- 改 `docs/plan/featureList.md`（加一行）
- 改 `docs/pi/index.md`（「相关」段加链接）
- 无源码、无测试、无迁移、无权限码、无端点

### 内容来源（结合官方 + 本仓）
- **联网核对官方扩展模型**：`@earendil-works/pi-durable` 的 `defineExtension` 五扩展位（tools/sections/hooks/wraps/tasks）、`defineTool` 字段、`section` system-prompt 重建、`replay: "safe"` 持久化契约、会话存扩展名非内容。
- **本仓源码逐锚点**：`tools/shared.ts:40`（`PiToolContext`）/`:75`（`auditAndUsage`）/`:51`（`prefixUpperBound`）/`:46`（`text`）/`:12`（正面清单注释）；`tools/registry.ts:50`（`PI_TOOL_NAMES`）/`:78`（`PI_EXECUTOR_TOOL_NAMES`）/`:144`（`executorToolset`）；`tests/unit/pi-tools-registry.test.ts:80`（schema 无 ownerUserId）/`:91`（description>8）/`:107`（22 builder name 集合）。

### 实测修正的口径
- `auditAndUsage` 调用方实测 **6** 个（`write-fact` / `write-fact-correct` / `write-note` / `write-task` / `write-task-complete` / `write-task-update`）。其中 `writeTaskUpdate` **仅执行器白名单**，不进对话 21 工具集。故：全系统 6 个自动写，对话集 5 个——两口径都对，规范 §3 已明确区分，避免与 `architecture.md` 表格的「5 自动写」混淆。
- `replay: "safe"` 实测 14 个，`defineTool` 实测 22 个，与读写三分法（14 只读 + 6 自动写 + 2 提议 = 22）自洽。

### 验证
- 纯文档，无测试可写。
- [x] 所有引用的行号 / 函数名 / 计数均经 `Read` / `grep` 实测核对
- [x] 官方扩展模型经 WebSearch 核对（`@earendil-works/pi-durable` npm + 官方文档）

### 完成记录（绑真实证据）
- 实际改动文件：新增 `docs/pi/development-spec.md`；改 `docs/plan/featureList.md`、`docs/pi/index.md`、本 plan。
- 证据：文档 12 节全部落盘；引用的每个源码锚点（`shared.ts:40/46/51/75`、`registry.ts:50/78/144`、测试 `:80/91/107`）均经本轮 `Read`/`grep` 实测；`auditAndUsage` 6 调用方、`replay:"safe"` 14、`defineTool` 22 经 grep 计数核对。
- 结果：Pi agent 开发规范成册，补齐「规范性」分册，与 runbook（操作）、architecture（描述）三册互补。
- 遗留：`docs/pi/index.md` 正文仍残留旧 19 工具口径（`:16` / `:58` / `:133`）与「可回滚审计」（`:36`，ADR-0095 已改纯只读）——属 architecture.md §5 已登记的陈旧口径，非本册范围，待统一清理。
