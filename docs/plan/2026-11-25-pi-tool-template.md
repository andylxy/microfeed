# Pi 工具 / 扩展立项模板

## 功能：新增 Pi 工具 / 扩展立项模板 `docs/pi/pi-tool-template.md`

- **状态**：✅ 已完成
- **日期**：2026-11-25

### 落点
- 层级：`docs/pi/`（纯文档；无源码改动）
- 分层约束：纯文档，不涉及 server / client / shared 代码
- 是否新增模块：否（新增一份文档模板，与 `agent-handbook.md` 同目录）

### 查重与扩展点
- 既有实现：项目模板族现有 `docs/plan/feature-template.md`（功能立项）、`docs/plan/fix-plan-template.md`（Bug）。两者是通用计划文档模板，缺 Pi 域专用骨架。
- 对应扩展点：`agent-handbook.md` 第三篇已有 5 步流程 + 三场景 + 13 条实施清单（叙述性），但无可复制填写的骨架。本模板补「复制即填」层，不重复讲解。
- `docs/pi/` 现有 3 文件：`agent-handbook.md` / `deploy-verify.md` / `index.md`，本模板为第 4 个。

### 影响面
- 新增 `docs/pi/pi-tool-template.md`（模板本体：Pi 立项字段 + 只读版/写库版两段工具文件代码骨架 + 三处接入清单 + 验证段 + 完成记录段）
- 改 `docs/pi/agent-handbook.md`：§3.3 加指向模板的提示、门禁 1 通用模板 → Pi 专用模板、末尾「相关」段加一条
- 改 `docs/pi/index.md`：相关段加一条指向模板
- 改 `docs/plan/featureList.md`：加一行（📋 规划中 → ✅ 已完成）
- 新增本 plan
- 无源码 / 测试 / 迁移 / 权限码 / 端点

### 上游隔离
- 新逻辑放新文件 `docs/pi/pi-tool-template.md`；`agent-handbook.md` / `index.md` 只插行级改动
- 架构决策：无（文档模板，不改动行为边界）

### 验证
- 纯文档；`astro check --root docs` 校验 frontmatter / 链接。
- [x] 模板内引用的源码锚点（`shared.ts` / `registry.ts` / `providers.ts` / 测试文件）与 handbook 一致
- [x] 代码骨架两版与范式源文件（`get-fang.ts` 只读 / `write-fact.ts` 写库）逐点对应

### 完成记录
- **commit**：`84cdab4`（`docs(pi): 新增 Pi 工具/扩展立项模板 pi-tool-template.md`，5 files changed, +262/−72）
- **实际改动 5 文件**（全部文档域，无源码 / 测试 / 迁移 / 权限码 / 端点）：
  - 新增 `docs/pi/pi-tool-template.md`（147 行模板本体）
  - 新增本 plan `docs/plan/2026-11-25-pi-tool-template.md`
  - 改 `docs/pi/agent-handbook.md`（§3.3 指向模板提示 + 门禁 1 通用模板 → Pi 专用模板 + 相关段一条）
  - 改 `docs/pi/index.md`（相关段一条指向模板）
  - 改 `docs/plan/featureList.md`（加一行，📋 规划中 → ✅ 已完成）
- **顺带修既有 bug**：`agent-handbook.md` 与 `pi-tool-template.md` 的 frontmatter 分隔符原为 `\---`（带反斜杠），Astro/Starlight 解析不出 frontmatter，`astro check` 报 `InvalidContentEntryDataError: title: Required`（上一轮写 handbook 时引入、当时误判通过）。改回合法 `---` 后校验通过。
- **验证**：`astro check --root docs` 8 files，0 errors / 0 warnings（1 个 `PageTitle.astro` `execCommand` deprecation hint 属 docs 模板既有，与本改动无关）。
- **提交隔离**：暂存仅含上列 5 个文档域文件，未混入工作树在途的 audit 域（`action-log.ts` / ADR-0095 / `featureList` audit 行等，已用选择性暂存排除）。
