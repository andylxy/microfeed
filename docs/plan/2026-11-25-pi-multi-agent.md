# Pi 多 agent 会话身份

## 功能：Pi agent 预设管理 + 同会话内多 agent 切换

- **状态**：✅ 已完成
- **日期**：2026-11-25
- **ADR**：`docs/novel-cms/adr/0096-pi-multi-agent-session-identity.md`（Accepted）
- **票据**：`.scratch/pi-multi-agent/`（7 张工单，blockers-first）

### 落点
- 层级：`src/server/pi/`、`src/pages/[adminPath]/pi/agents/` + `ajax/pi/agents/`、`src/components/admin/pi/`、`migrations/`、`src/shared/`、`tests/`
- 分层约束：server 只用绑定 / D1 / 运行时；shared 放视图类型与 Zod，不下依赖 server 名单
- 是否新增模块：否（Pi 模块内第 10 页 + 新表）

### 根因
Pi 只有一个硬编码身份（`SYSTEM_PROMPT` 写死 21 工具），无 agent 管理、无切换。用户要求前端管理 agent tool / 多 agent 切换，且明确「数据不要因切换丢失」。grill-with-docs 六问收敛为「agent = 会话内可变身份、预设全站共享超管配置、用户选用、transcript 标记但不隔离」。

### 影响面
- 新表 `pi_agent_preset`（9 列，无 owner_user_id）+ 2 权限码四镜像 + i18n 两份各 22 键
- 新增 server 层 `agent-preset-store.ts` / `agent-preset-handlers.ts` / `agent-switch.ts`
- 改 `PiAssistant.ts` 加 `setAgent` RPC；改 `SYSTEM_PROMPT` 删写死工具名
- 新增 3 个 ajax 预设 CRUD 端点 + 1 个会话切换端点
- 新增 `pi/agents/index.astro` + `PiAgentsTab.tsx`；改 `PiChatTab.tsx` 加 agent 下拉
- 新增 2 个测试文件，改 2 个既有测试文件
- 无 DO 路由改动、无会话表结构改动、无账号隔离改动

### 上游隔离
- 新逻辑放新文件（agent-*），既有文件只插行级改动
- ADR-0096 已按规则先写后引用

### 验证
- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`
- 自验（只读 / 编译层）：`tsc --noEmit` 0 error、`eslint` 0 告警、`astro check --root docs` 0 error / 0 warning、0219 迁移在内存库实跑通过
- [x] 写出测试（不运行）：`pi-agent-preset.test.ts`、`pi-agent-switch.test.ts`、registry prompt 拆层 2 用例
- [x] 只读探针：迁移建 1 表 9 列 + 2 权限码 + 3 节点，无 owner_user_id、有 deleted_at

### 完成记录
- **实现提交**：`0a024d3`（feat(pi): 多 agent 会话身份——全站预设 + 同会话内切换，31 files changed, +1545/−15）
- **实际改动**：7 工单全部执行完毕（方案加固 / 数据层 / CRUD API / 切换核心 / 管理页 / chat 下拉 + prompt / 收尾）
- **循环修复**：tsc 首轮 6 处 TS 错误（Badge variant→tone、params.id 可空 ×3、测试未用 import、ToolRegistration 断言）已全修，第二轮 tsc 0 error
- **自验（编译层，非门禁证据）**：tsc 0 error、eslint 0 告警、astro check 0 error / 0 warning、迁移内存库实跑通过、i18n 两份 22 键一致且占位符一致
- **完成证据**：commit hash `0a024d3`（`git show --stat 0a024d3` 可复核 31 文件改动）——按 `feature-template.md` 要求绑真实证据
- **门禁**：测试只写不跑；待用户手动触发 `.microfeed-gate-subset` 后按真实输出回写（未触发前不宣称测试通过）
- **遗留**：无
