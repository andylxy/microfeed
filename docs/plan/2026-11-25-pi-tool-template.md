# Pi 工具 / 扩展立项模板

## 功能：新增 Pi 工具 / 扩展立项模板 `docs/pi/pi-tool-template.md`

- **状态**：🔨 进行中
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

### 完成记录（做完后补）
- 待补：commit hash、`astro check` 结果、改动文件清单。
