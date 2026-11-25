# Pi 默认助手改为可编辑的真实预设行

> 承接：ADR-0098（默认 agent 全局指针）、ADR-0099（本决策）。用户原话：「默认,可以修,这些内容需要调整的.只禁止不可删除.」

## 功能：默认助手落成真实行，禁删禁停用

- **状态**：进行中
- **日期**：2026-11-25
- **用户诉求**：ADR-0098 D7 的合成只读卡片让默认助手改不了人设与工具；要求默认可编辑，只禁止删除。

### 落点

- 层级：`migrations`（1 列 + 1 行数据）、`src/server/pi`（store 读侧作用域、handler 去合成条目、switch 空人设）、`src/components/admin/pi`（管理页去掉只读分支）、`src/shared`（类型删 `builtin`、schema 允许空人设、i18n 两份）。
- 分层约束：`tool_scope` 的读分支在 server store（`PI_TOOL_NAMES` 是 server 层真源），组件只按端点返回的 `toolNames` 渲染勾选。
- 是否新增模块：否。

### 查重与扩展点

- 既有实现：`agent-preset-store.ts`（读写与行形状）、`agent-preset-handlers.ts`（白名单与默认守卫）、`PiAgentsTab.tsx`（管理页）、`migrations/0219`（表结构）、`migrations/0221`（`default_key`）。
- 对应扩展点：加 D1 迁移（0222）；复用既有 `PATCH /ajax/pi/agents/[id]` 编辑默认行，**不加端点**。
- 不加页面、不加权限码 → `AdminPageGuards.ts` 与四镜像不动。

### 影响面

**迁移 0222**

1. `ALTER TABLE pi_agent_preset ADD COLUMN tool_scope TEXT NOT NULL DEFAULT 'custom'`——存量行全部 `'custom'`，行为与升级前一致。
2. `INSERT ... WHERE NOT EXISTS (default_key = 'default')` 插默认行：`id='pi-default'`、`name='默认助手'`、`instructions=''`、`tool_names='[]'`、`tool_scope='all'`、`enabled=1`。
3. 判据不带 `deleted_at`：唯一索引全量唯一，软删行仍占槽位，再插会撞索引。

**服务端**

- `agent-preset-store.ts`：三处 SELECT 增选 `tool_scope`；`toPreset` 在 `tool_scope='all'` 时忽略 `tool_names`、返回 `PI_TOOL_NAMES` 全量；`updateAgentPreset` 在未传 `toolNames` 时整条 SQL 不碰 `tool_names`/`tool_scope`（否则 NULL 语义会退化成快照），传了就同时写 `tool_scope='custom'`；`createAgentPreset` 显式写 `'custom'`。
- `agent-preset-handlers.ts`：删 `builtinEntry` 与 `SYSTEM_PROMPT` import，列表直接返回库内行。
- `agent-switch.ts`：`buildAgentChange` 在附加段为空时只写身份守卫，不留前导空行。

**前端**

- `PiAgentsTab.tsx`：删只读弹窗、`builtin` 徽标、「复制为预设」、`label()` 分支；默认行只渲染「编辑」，其余按钮照旧；新建从空工具集开始。
- i18n：删 6 键（`builtinName` / `builtinBadge` / `builtinHint` / `builtinReadonly` / `copyFromBuiltin` / `view`），`defaultLocked` 与 `instructionsHint` 改文案，双语各一份。

**D1 查询**

- 默认行：`WHERE default_key = 'default'` 走唯一索引，扫 1 行。
- 列表：未软删行全扫（超管手工配置，当前 < 10 行），排序用既有 `pi_agent_preset_listing`。

### 上游隔离

- `pi_agent_preset` 是 0219 建的本项目自有表，无上游 fork 风险。

### 数据完整性核准

| 风险 | 处置 |
| --- | --- |
| 新增工具后默认助手少工具 | 默认行 `tool_scope='all'`，读侧取 `PI_TOOL_NAMES` 全量；只改名字不动工具列 |
| 只改名字把工具清单冻成快照 | `updateAgentPreset` 在 `patch.toolNames === undefined` 时 SQL 不含工具列 |
| 默认行被停用 → 默认身份静默消失 | `toggleAgentPresetHandler` 对默认行 `enabled:false` 返 400 |
| 默认行被删 → 新会话无默认 | `deleteAgentPresetHandler` 对 `isDefault` 返 400 |
| 已有运营默认被覆盖 | 迁移 `WHERE NOT EXISTS` + 唯一索引；探针验「已有默认时不插入」 |
| 空人设被 `min(1)` 拦住 | schema 改纯 `.max()`；单测覆盖空人设可建 |
| `tool_scope` 与 `tool_names` 不一致 | 写入侧：`'all'` 只在迁移里出现，`'custom'` 必带显式数组；读侧只认 `tool_scope` |
| 下拉出现两个「默认助手」 | `listAgentOptions` 加 `AND default_key IS NULL`；默认行由首项代表（D6，提交 `f9be6c0`） |

### 回滚

```sql
DELETE FROM pi_agent_preset WHERE id = 'pi-default';
ALTER TABLE pi_agent_preset DROP COLUMN tool_scope;
```

回滚后默认指针可能落在运营另设的预设上，不自动回内置。

## 执行工单

| # | 工单 | 完成判据 |
| --- | --- | --- |
| 01 | ADR-0099 + ADR-0098 D7 修订注记 | `adr:check` 99 份唯一编号 |
| 02 | 迁移 0222 | `node:sqlite` 内存库探针全 PASS（列/行/幂等/存量跳过） |
| 03 | store 作用域与 update 分支 | 单测覆盖 all/custom 两条路径与「只改名字不冻结」 |
| 04 | handler 去合成条目 + switch 空人设 | `tsc` 0 error、`eslint` 0 告警 |
| 05 | 管理页去只读分支 + i18n 清理 | `check-i18n` 两份等键 |
| 06 | 文档回写（featureList / 本 plan） | 无残留 `builtin` 口径 |

## 完成记录

- **实现提交**：`787eb56` — `git diff --stat` = 14 files changed, +401/−207；3 个新增文件：`docs/novel-cms/adr/0099-pi-default-agent-editable-row.md`、本 plan、`migrations/0222_data_pi_default_agent_row.sql`。**补丁提交**：`f9be6c0` — 对话页下拉隐去默认行（5 文件 +27/−37），对应 ADR-0099 D6。
- **迁移探针**：14/14 PASS — `tool_scope` 列存在 / 恰插 1 条默认行 / `id`·`scope`·`default_key`·`enabled`·空人设 5 项 / 时间 T19 / INSERT 重跑仍 1 行 / 已有默认跳过 / 存量行 `custom` 且内容未改 / 存量普通行 + 默认行共 2 行。
- **静态校验**：`npx tsc --noEmit` 0 error；`eslint` 10 个改动文件 0 告警；`check-adr` 99 份；`check-migrations` 218 文件 0108→0222 连续；`check-i18n` 3443/3443；`check-endpoint-registration` 30 handler 全注册。
- **门禁**：测试只写不跑（`pi-agent-preset.test.ts` 新增 5 用例 + 改 4 处断言），待用户手动触发 `.microfeed-gate-subset`。
- **遗留**：远端 D1 的 0222 待 deploy 自动应用；本地实例库需用户手动 apply。
