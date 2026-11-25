# Pi 默认 agent 数据化 + 会话身份改专用列

> 承接：ADR-0096（多 agent 会话身份）、ADR-0097（Pi 对话两码下发编辑角色）。本决策见 `docs/novel-cms/adr/0098-pi-default-agent-and-identity-columns.md`。

## 功能：Pi 默认 agent 数据化 + 会话身份改专用列

- **状态**：进行中
- **日期**：2026-11-25
- **用户诉求**：①「当前默认 agent 相关数据没有在 agent 管理里」②「C，ext1 不要占用备用，添加专用字段」

### 落点

- 层级：`migrations`（DDL + 数据搬迁）、`src/server/pi`（预设默认标记、默认解析、身份读写、DO 方法）、`src/pages/[adminPath]/ajax/pi`（新端点 + 3 处响应扩字段）、`src/components/admin/pi`（管理页内置卡片、对话页下拉）、`src/shared`（类型、URL 常量、i18n 两份）。
- 分层约束：预设与身份的 SQL 全在 `src/server/pi`（持 D1 绑定）；组件只经 ajax 端点读写，不 import server；`src/shared` 只放形状与 URL，白名单校验仍在 server handler（`PI_TOOL_NAMES` 在 server 层）。
- 是否新增模块：否（沿用 `pi_agent_preset` 与 `pi_session`）。

### 查重与扩展点

- 既有实现：
  - 预设表与 CRUD：`migrations/0219_schema_pi_agent_preset.sql`、`src/server/pi/agent-preset-store.ts`、`agent-preset-handlers.ts`、`src/pages/[adminPath]/ajax/pi/agents/{index,[id],[id]/toggle}.ts`。
  - 会话身份：`src/server/pi/agent-switch.ts`（原写 `pi_session.ext1`）、`PiAssistant.setAgent`、`ajax/pi/[sessionId]/agent.ts`。
  - 管理页与下拉：`src/components/admin/pi/PiAgentsTab.tsx`、`PiChatTab.tsx`。
- 对应扩展点：加 D1 迁移（0221）；加 API 端点（`agents/[id]/default`、`[sessionId]/agent` 的 DELETE）；扩既有 ajax 响应字段（`agent-options`、`state`）。
- 不加页面、不加权限码 → `AdminPageGuards.ts` 与四镜像不动。

### 影响面

**迁移 0221（三组动作）**

1. `pi_agent_preset` 加 `default_key TEXT` + 全量唯一索引 `pi_agent_preset_default_key`。默认行写 `'default'`，其余行 `NULL`（SQLite 唯一索引放行多个 NULL）。不用「布尔列 + 部分唯一索引 `WHERE is_default=1`」——带绑定参数的查询无法让 SQLite 证明蕴含索引谓词，EQP 退化为 `SCAN`（2026-11-24 在 `pi_task.ext3` 上实测过）。
2. `pi_session` 加 5 个专用列：`agent_preset_id` / `agent_preset_name` / `agent_from_preset_id` / `agent_from_preset_name` / `agent_switched_at`。`ext1` 恢复为备用列。
3. 存量搬迁：`ext1` 里是 ADR-0096 写的切换记录 JSON（5 键），用 `json_valid(ext1) = 1` 守卫抽到新列，随后把 `ext1` 置 `NULL`。

**服务端**

- `agent-preset-store.ts`：`listAgentPresets` 增选 `default_key`；新增 `getDefaultAgentPreset`（`WHERE default_key = 'default'`，唯一索引点查）、`setDefaultAgentPreset`（`db.batch`：先清旧默认再置新默认）。
- `agent-preset-handlers.ts`：列表 prepend 内置默认条目（`id=""`、`builtin=true`、人设取 `SYSTEM_PROMPT`、工具取 `PI_TOOL_NAMES` 21 个、`isDefault` 视有无数据库默认行）；新增 `setDefaultAgentPresetHandler`；`deleteAgentPresetHandler` / `toggleAgentPresetHandler` 拒绝对默认行动手（400）；新增 `applyDefaultAgentIfNeeded`（无身份记录时把全局默认套到会话）。
- `agent-switch.ts`：`readSwitchRecord` / `writeSwitchRecord` 换成 `readAgentIdentity` / `writeAgentIdentity`，SQL 改 5 列；新增 `buildBuiltinAgentChange`（回内置默认：`instructions` 空串 + 全量工具对象）。
- `PiAssistant.ts`：`setAgent` 改写身份列；新增 `clearAgent`（configure 回内置 + 记 from/to/时间）。
- 端点：`agents/[id]/default.ts`（新，POST）、`[sessionId]/agent.ts`（+DELETE 回内置）、`[sessionId]/prompt.ts`（`!session.lastOperationId` 时套全局默认）、`[sessionId]/state.ts`（回传当前身份）、`ajax/pi/agent-options`（+`defaultPreset`）。

**前端**

- `PiAgentsTab.tsx`：内置默认卡片（只读、带「内置」徽标、可「复制为预设」）、每条预设加「设为默认」与「当前默认」徽标；默认行不渲染停用/删除。
- `PiChatTab.tsx`：下拉第一项语义改为「跟随默认」，有数据库默认时标签带其名称；选中态由 `state.agent` 回填；选「默认助手」发 DELETE 清身份。

**D1 查询**

- 默认行：`WHERE default_key = 'default'` 走唯一索引，扫 1 行。
- 会话身份：`pi_session` 主键 + `owner_user_id` 点查，扫 1 行；新建会话首次提交才会走到。
- 唯一索引建在 `default_key` 上，行数级为超管手工配置的预设条数（当前 < 10）。

### 上游隔离

- `pi_agent_preset` 与 `pi_session` 都是本项目自有表（0203 / 0219 建），无上游 fork 风险；`CONTEXT.md` / `handbook` 只改本项目段落。

### 数据完整性核准（逐项）

| 风险 | 处置 |
| --- | --- |
| 两条默认行 | 唯一索引 `pi_agent_preset_default_key` 在 DB 级拦截；`setDefaultAgentPreset` 同批先清后置 |
| 默认行被删 → 指针悬垂 | DELETE 直接 400；`getDefaultAgentPreset` 再加 `deleted_at IS NULL`，软删状态按「无默认」处理 |
| 默认行被停用 | toggle 400；`setDefaultAgentPreset` 前校验 `enabled = 1` |
| 首提交重复套默认 | 判据 `!session.lastOperationId`；`applyDefaultAgentIfNeeded` 内再查一次身份记录，有记录直接返回 |
| 切换记录丢失 / 脏值 | 新列无 JSON 解析；`json_valid` 只用于一次性搬迁，脏行原样留在 `ext1` |
| 跨账号越权 | 所有 UPDATE 带 `owner_user_id = ?`；DO 侧 `claimOwner` 不变 |
| 409 快照守卫被掩盖 | 全程不写 transcript entry，`transcript_epoch` / `last_operation_id` 不动 |
| 预设含已退役工具 | 选用或作为默认时 `resolveToolRegistrations` 抛 400（fast-fail，不静默丢工具）；管理员需修正预设 |

### 回滚

```sql
ALTER TABLE pi_session DROP COLUMN agent_switched_at;
ALTER TABLE pi_session DROP COLUMN agent_from_preset_name;
ALTER TABLE pi_session DROP COLUMN agent_from_preset_id;
ALTER TABLE pi_session DROP COLUMN agent_preset_name;
ALTER TABLE pi_session DROP COLUMN agent_preset_id;
DROP INDEX IF EXISTS pi_agent_preset_default_key;
ALTER TABLE pi_agent_preset DROP COLUMN default_key;
```

数据不可逆点只有一处：`ext1` 在搬迁后置空，回滚需靠备份恢复切换记录。

## 执行工单

| # | 工单 | 完成判据 |
| --- | --- | --- |
| 01 | ADR-0098 + ADR-0096 D5/D7 修订注记 | 两份文档落盘，`adr:check` 唯一编号 |
| 02 | 迁移 0221 | `node:sqlite` 内存库跑两遍，列存在 / 搬迁正确 / `ext1` 清空 / 第二行默认被唯一索引拒 |
| 03 | 存储层与身份层（store / switch） | 单测覆盖默认行切换、身份读写、账号隔离 |
| 04 | DO 与 4 个 ajax 端点 | 类型检查通过；首提交解析有单测 |
| 05 | 管理页与对话页 | 内置卡片只读、设为默认、回显、回默认链路 |
| 06 | 文档回写（CONTEXT / handbook / featureList / 本 plan） | 零残留旧口径（`切换记录写 ext1`） |

## 完成记录

- **实现提交**：`417ddb8` — `git diff --stat` = 24 files changed, +1052/−169；4 个新增文件：`docs/novel-cms/adr/0098-pi-default-agent-and-identity-columns.md`、本 plan、`migrations/0221_schema_pi_agent_default.sql`、`src/pages/[adminPath]/ajax/pi/agents/[id]/default.ts`。
- **迁移探针**（`node:sqlite` 内存库跑真迁移）：17/17 PASS — 5 列存在 / `default_key` 存在 / JSON 搬迁 4 项 / 搬完 `ext1` 为 NULL / 脏 `ext1` 不搬且原样保留 / 空 `ext1` 不被改写 / 唯一索引拦住第二条 `default` / 默认行恒为 1 / 第二份新库结果一致。
- **静态校验**：`npx tsc --noEmit` 0 error；`eslint` 15 个改动文件 0 告警；`check-adr` 98 份唯一编号；`check-migrations` 217 文件 0108→0221 连续；`check-i18n` 3449/3449；`check-endpoint-registration` 25 handler 全注册；`check-server-layout` 32 项全白名单；`check-d1-scan` 大表全扫 0 / 索引全扫 0 / TEMP B-TREE 0。
- **门禁**：测试只写不跑（`tests/unit/pi-agent-switch.test.ts`、`tests/unit/pi-agent-preset.test.ts` 已改/加），待用户手动触发 `.microfeed-gate-subset` 后据实回写。
- **遗留**：远端 D1 的 0221 待 deploy 自动应用；本地实例库要立即生效需对该实例库单独 `d1 migrations apply`（用户手动动作）。`ext1` 搬迁不可逆，回滚需备份。
