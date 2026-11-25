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

---

## 收尾：Pi 对话权限向编辑角色开放（ADR-0097）

- **状态**：✅ 已完成（代码 + 迁移；门禁待用户手动触发）
- **日期**：2026-11-25
- **ADR**：`docs/novel-cms/adr/0097-pi-chat-permissions-for-editor.md`（Accepted，用户拍板方案 A）
- **起源**：上一轮 `/code-review` 的唯一未闭环项——21 个 Pi 码全只授 `super_admin`，普通用户看不到 Pi 分组，ADR-0096 D4 的「其他用户只能选用」不可达。

### 根因
`EDITOR_PERMISSIONS`（`seed.ts:151-212`）原本 0 个 `pi-` 码。授权模型有三条路（全开放 / 只开对话 / 维持超管），用户选「只开对话两码」。

### 实现（偏离原描述一处，已量化核准）
- 下发 **2 码**：`content:pi-chat:read` + `content:pi-chat:manage`（原描述的 3 码含 `pi-agents:read`）。`EDITOR_PERMISSIONS` 22 → **24** 条，`readonly` 共用同列表同增 2 条。
- **不下发 `content:pi-agents:read`** 的理由：`listAgentPresets` 的 SELECT 取 8 列含 `instructions` + `tool_names`，handler 另返 `availableTools` 22 名（`agent-preset-store.ts:19-25`、`agent-preset-handlers.ts:46-51`）。下发该码 = 编辑角色一次 GET 读到全站 agent 的人设文本与工具清单，与 ADR-0096 D4「看不到人设文本与工具勾选」冲突。
- 改开窄端点 `GET /ajax/pi/agent-options`（守 `content:pi-chat:read`），响应键集合严格为 `entries[].{id,name,description}`；SQL 层 `WHERE deleted_at IS NULL AND enabled = 1`，不 SELECT 配置列。chat 下拉改调该端点（`PiChatTab.tsx:332`）。
- 迁移 `0220_data_grant_pi_chat_to_editor.sql`：4 行 `ext_role_permissions`（editor / readonly × 2 码，`INSERT OR IGNORE` + `WHERE EXISTS` 角色守卫）+ 两个角色成员的 `ext_user_permissions` 快照 DELETE + INSERT…SELECT 重算（不重算则读侧仍旧 403）。

### 影响面（10 文件）
- 新增：`migrations/0220_...sql`、`docs/novel-cms/adr/0097-...md`、`src/pages/[adminPath]/ajax/pi/agent-options.ts`
- 改：`src/server/rbac/seed.ts`（24 条 + CATALOG_NOTES 1 条）、`src/server/pi/agent-preset-store.ts`（`listAgentOptions` 窄查询）、`src/server/pi/agent-preset-handlers.ts`（`listAgentOptionsHandler`）、`src/shared/Pi.ts`（`PiAgentOption`）、`src/shared/StringUtils.ts`（`ajaxPiAgentOptions`）、`src/components/admin/pi/PiChatTab.tsx`（fetch + 类型）、`src/shared/RbacPermissionDocs.ts`（3 条 caveats）
- 测试：`tests/unit/pi-agent-preset.test.ts` +2 用例（严格键集合 / 停用软删不进下拉）、`tests/worker/rbac.test.ts` editor 15 → 17 并断言两码在手、`pi-agents:read` 不在

### 验证（自验，非门禁证据）
- `tsc --noEmit` 0 error（首轮 1 处 `noUncheckedIndexedAccess`：`entries[0]` 可能 undefined，已改用局部变量 + fast-fail 抛错）
- `eslint` 10 个改动文件 0 告警
- `rbac:check` 通过：81 个码，seed / 迁移 / 说明三处齐
- `adr:check` 通过：97 份 ADR 唯一编号；`migrations:check` 通过：216 文件，0108→0220 连续
- `i18n:check` 通过：3440 / 3440 键，本改动未新增语言键
- 迁移只读探针（`node:sqlite` 内存库，跑两遍验幂等）5/5 PASS：授权 4 行 / editor 快照 4 码含新两码 / readonly 快照 3 码含新两码 / 无关账号 1 码不变 / 快照行数 3 不变

### 完成记录
- **实现提交**：`caa2a20`（feat(rbac): Pi 对话两码向编辑角色开放（ADR-0097），13 files changed, +324/−25，含 3 个新增文件）
- **实际改动**：13 文件 = 新增 3（ADR-0097 / 迁移 0220 / 窄端点 `agent-options.ts`）+ 改 10（seed / store / handlers / Pi.ts / StringUtils / PiChatTab / RbacPermissionDocs / plan + 2 个测试）
- **工作树隔离**：工作树同时存在在途的 ADR-0095（Pi 审计只读化）改动，`git add` 会把 audit 域混进本次提交。用「HEAD blob 重建 + 只应用本任务改动 + `git hash-object -w` + `git update-index --cacheinfo`」精确暂存 4 个共享文件（Pi.ts / StringUtils.ts / seed.ts / RbacPermissionDocs.ts），工作树的 audit 改动原样未动。
- **顺带修复**：`RbacPermissionDocs.ts` 里 `content:pi-agents:read` 与 `content:pi-agents:manage` 各存在两份对象键（字面量后者覆盖前者），本轮合并为一份；`rbac:check` 与 `tsc` 均通过。
- **完成证据**：commit hash `caa2a20`（`git show --stat caa2a20` 可复核 13 文件改动）
- **门禁**：测试只写不跑；待用户手动触发 `.microfeed-gate-subset` 后按真实输出回写（未触发前不宣称测试通过）
- **遗留**：远端 D1 的 0220 待 deploy 时自动应用；本地实例库如需立即生效需对该实例库单独 `d1 migrations apply`（属用户手动触发动作）
