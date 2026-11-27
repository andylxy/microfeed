# Pi agent 开发手册（三册合一）

## 功能：Pi agent 三册合一为 `docs/pi/agent-handbook.md`

- **状态**：✅ 已完成
- **日期**：2026-11-25

### 落点
- 层级：`docs/pi/`（文档；无源码改动）
- 分层约束：纯文档
- 是否新增模块：否（合并既有三册）

### 根因（为何合）
三册按「写作视角」而非「读者任务」切，同一工具体系写了三遍：`architecture.md`（怎么跑）、`add-tools-and-extensions.md`（怎么加）、`development-spec.md`（要遵守什么）。实测重叠：`PI_TOOL_NAMES` / `ownerUserId` / `replay` / `执行器` / `SYSTEM_PROMPT` **3 册全有**，`defineExtension` 3 册，工具数量口径 2 册——无单一来源。三册体量相当（168/169/176 行），是平行三份重叠叙述，非主从。读者单一（做 Pi 能力开发的人 + AI）、场景连续（理解→加东西→守规则），合并消除三处同步负担。

### 影响面
- 新增 `docs/pi/agent-handbook.md`（合一册，5 篇）
- 删除 `docs/pi/architecture.md`、`docs/pi/add-tools-and-extensions.md`、`docs/pi/development-spec.md`
- 改 `docs/pi/index.md`（相关段：三册链接 → 一册；顺手清正文陈旧口径）
- 改 `docs/plan/featureList.md`（加一行）
- 无源码 / 测试 / 迁移 / 权限码 / 端点

### 合并时顺手清理的陈旧口径
1. 19 工具 → 22 唯一工具（对话 21 + 执行器专用 `writeTaskUpdate`）✅ 已清（`index.md:16/58/133`）
2. 4 执行器工具 → 5 ✅（新册口径正确）
3. ~~「`pi_action_log` 可回滚」→ 纯只读~~ **未改**：ADR-0095 在途未提交，HEAD 的 `action-log.ts` 仍有 3 处 `rollback*`，当前提交状态审计**仍可回滚**。新册速查表按当前状态写「可回滚」并标注 ADR-0095 落地后需同步，不预先断言未来行为。

### 验证
- 纯文档；`astro check --root docs` 校验 frontmatter / 链接。
- [x] 合并后无三处陈旧口径残留
- [x] `index.md` 链接指向新册
- [x] `astro check --root docs`：8 files，0 errors / 0 warnings（1 个 `PageTitle.astro` `execCommand` deprecation hint 属 docs 模板既有，与本合并无关）

### 完成记录
- **commit**：`47afcb6`（`docs(pi): Pi agent 三册合一为 agent-handbook.md`，7 files changed, +427/−520）
- **实际改动 7 文件**（全部文档域，无源码 / 测试 / 迁移 / 权限码 / 端点）：
  - 新增 `docs/pi/agent-handbook.md`（合一册，5 篇 + 易混淆口径速查表）
  - 删除 `docs/pi/architecture.md`、`docs/pi/add-tools-and-extensions.md`、`docs/pi/development-spec.md`（`git rm`）
  - 改 `docs/pi/index.md`（相关段三册链接 → 一册；清 `:16/58/133` 陈旧口径 19→22 唯一工具）
  - 新增本 plan `docs/plan/2026-11-25-pi-agent-handbook-merge.md`
  - 改 `docs/plan/featureList.md`（加一行，📋 规划中 → ✅ 已完成）
- **陈旧口径清理**：19 工具 → 22 唯一工具（对话 21 + 执行器专用 `writeTaskUpdate`）；4 执行器工具 → 5。`pi_action_log` 按**当前提交状态**写「可回滚」并标注 ADR-0095 提交后需同步（ADR-0095 在途未跟踪，HEAD `action-log.ts` 仍有 3 处 `rollback*`，不预先断言未来行为）。
- **禁用黑话自查**：新册全文 `落地` / `钉死` / `对齐` 计数 = 0。
- **提交隔离**：暂存仅含上列 7 个文档域文件，未混入工作树在途的 audit 域（`action-log.ts` / ADR-0077/0080 / migrations 0213·0216 / `PiAuditTab.tsx` 等）。
