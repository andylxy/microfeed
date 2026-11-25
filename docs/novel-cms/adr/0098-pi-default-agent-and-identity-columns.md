# ADR-0098: Pi 默认 agent 落成「全局默认指针」，会话身份改 5 个专用列

ADR-0096 让 agent 预设可配置，但「默认助手」仍只存在于代码常量（共享底座 `SYSTEM_PROMPT` + 21 个工具全量装配），`pi_agent_preset` 里没有对应行。由此有三处可观测缺口：管理页看不到默认 agent 的任何数据；用户选了某个预设之后没有路径切回默认（`PiChatTab.tsx:509` 判空直接 return，端点 schema 也拒空串）；刷新页面后下拉恒显示「默认助手」（`selectedAgentId` 初始化为空串，`state` 端点不回传会话身份）。同时 ADR-0096 D5 为省一列把切换记录写进 `pi_session.ext1`，用户明确要求备用列不要占用。本决策确定：**默认 agent 做成指向某条预设的全局指针，无指针时回落代码内置；会话身份改用 5 个专用列，`ext1` 恢复为备用列。**

- 状态：Accepted（2026-11-25 用户拍板方案 C，并追加「ext1 不要占用备用，添加专用字段」；同日实现）
- 关联：ADR-0096（多 agent 会话身份，本决策修订其 D5/D7）、ADR-0097（Pi 对话码下发编辑角色）、ADR-0091（退役工具名先例，决定预设含退役工具的处理方式）、`migrations/0203_seed_pi.sql`（`pi_session` 建表）、`migrations/0219_schema_pi_agent_preset.sql`（预设表建表）
- 依据：用户 2026-11-25 对话——「当前默认 agent 相关数据没有在 agent 管理里」「C，ext1 不要占用备用，添加专用字段」

## 决策

### D1 默认身份是「指针」，不复制一份人设出来

全局默认 = `pi_agent_preset` 里被标记的那一行。管理页配置默认 agent，实际是配置这条预设；没有标记行时使用代码内置默认（共享底座 + 全量 21 个工具）。

- **为什么不做一份独立的内置默认行并把底座文本抄进库**：底座 `SYSTEM_PROMPT`（`src/server/pi/tools/registry.ts:92-102`）是所有 agent 共同叠加的 section，抄一份进 `pi_agent_preset.instructions` 就有两份真源，改底座时默认行不会跟着变，两个 agent 会在同一段口径上给出不同行为。
- **默认的人设从哪来**：仍由被标记预设自己的 `instructions` 提供，截图/文本都不复制。
- **量化**：新增列 1 个（`default_key`），新增索引 1 个，新增预置数据 0 行。

### D2 默认标记用 `default_key` + 全量唯一索引

`pi_agent_preset` 加 `default_key TEXT`，默认行取值 `'default'`，其余行 `NULL`；建 `CREATE UNIQUE INDEX pi_agent_preset_default_key ON pi_agent_preset (default_key)`。

- **为什么不用布尔列 + 部分唯一索引**（`UNIQUE ... WHERE is_default = 1`）：带绑定参数的查询无法让 SQLite 证明查询蕴含部分索引谓词，`EXPLAIN QUERY PLAN` 退化为 `SCAN`（2026-11-24 在 `pi_task.ext3` 幂等键上实测过同一现象）。全量唯一索引 + 写入 `NULL` 放行无键行，既能用等值点查，又让「至多一条默认」成为 DB 级约束。
- **为什么不用 settings 单值行**：多一张表只为一个指针；且默认行被删时要靠应用层兜。唯一索引把约束交给 DB。
- **写入方式**：`setDefaultAgentPreset` 用 `db.batch` 先清旧默认（`WHERE default_key = 'default' AND id <> ?`）再置新默认，单批事务，不会出现两条默认。

### D3 会话身份改 5 个专用列，`ext1` 恢复备用

`pi_session` 加 `agent_preset_id` / `agent_preset_name` / `agent_from_preset_id` / `agent_from_preset_name` / `agent_switched_at`。

- **拆 5 列而不是 1 个 JSON 列**：读侧不再解析 JSON，省掉「坏 JSON 抛错还是回落」的判断分支；名称单独留快照列，预设被软删后会话仍能显示当时用的是哪个 agent。
- **NULL 的语义**：`agent_preset_id IS NULL` = 内置默认；`agent_switched_at IS NULL` = 从未切换过。`from_*` 同理（NULL = 从内置默认切来）。
- **时间口径**：`agent_switched_at` 走 `nowIso()`，与 `pi_session` 其余列同一域（T19）。
- **存量搬迁**：迁移 0221 用 `json_valid(ext1) = 1` 守卫把 ADR-0096 写的 5 键 JSON 抽到新列，随后 `ext1` 置 `NULL`。不可解析的 `ext1` 原样保留在列里，不猜内容。
- **为什么不能继续写 `ext1`**：用户明确要求备用列保留给后续用途；且同一列被两个模块解析时，任何一侧的格式演进都会互相污染。

### D4 首条消息前解析全局默认，落在 ajax 提交层

判据：`pi_session.last_operation_id IS NULL`（该会话从未提交成功）且 `pi_session.agent_switched_at IS NULL`（从未切换过）。满足时读全局默认预设，经既有 `stub.setAgent` 套到会话，随后身份列写库。

- **为什么不改 DO 运行路径**：`PiAssistant.submitPrompt` 拿不到 `sessionId`（只收 `sessionModelId`），要在 DO 内解析默认就得给 RPC 加参并把 D1 读取塞进 run 前；ajax 提交层已经握着 `session` 行（`requireActivePiSession` 返回 `lastOperationId`），读一次默认预设即可，DO 侧零改动。
- **老会话不受影响**：已有提交的会话 `last_operation_id` 非空，判据不成立，身份保持原样。这符合 ADR-0096 的会话快照语义——默认配置对「还没说过话的会话」生效。
- **代价**：新建会话首次提交多一次 `pi_agent_preset` 等值点查；默认预设含已退役工具名时，首条消息 400（`resolveToolRegistrations` fast-fail），需管理员先修预设。两条都记录在案。

### D5 切回默认 = 清身份，`configure` 回内置

新增 `DELETE /ajax/pi/[sessionId]/agent`：DO 侧 `clearAgent` 调 `Conversation.configure({instructions: "", modelTools: 全量工具对象})`，再把 5 列写回「无预设」形态（`from_*` 记上一次，`agent_switched_at` 记本次时间）。

- **为什么允许 `instructions` 空串**：ADR-0096 D2 记录 SDK 对空串按「清空」处理。预设 CRUD 仍拒空串（`piAgentPresetCreateSchema` 的 `min(1)`），只有回内置这条路径传空。
- **语义**：清身份后，该会话下次仍遵守 D4 的判据——若已有消息则不再套默认，若还没说话，首条消息会套当时的全局默认。

### D6 默认行禁删、禁停用

`deleteAgentPresetHandler` 对 `isDefault` 行返回 400；`toggleAgentPresetHandler` 对 `enabled: false` 的默认行返回 400；`setDefaultAgentPreset` 要求目标行 `enabled = 1`。`getDefaultAgentPreset` 另加 `deleted_at IS NULL`，即使有行绕过守卫被软删，读侧也按「无默认」处理。

- **为什么拒而不是自动改指向**：自动把默认转给另一条预设会让新会话突然换身份，管理员看不出发生了什么；400 把选择权留在人手里。

### D7 管理页展示内置默认只读卡片

`GET /ajax/pi/agents` 的 `entries` 首位插入一条合成条目：`id=""`、`builtin=true`、`instructions=SYSTEM_PROMPT`、`toolNames=PI_TOOL_NAMES`（21）、`isDefault` 视有无数据库默认行。UI 只读展示并提供「复制为预设」（预填人设与工具），不提供编辑/停用/删除。

- **为什么要展示它**：这是「默认 agent 数据不在管理里」的直接修复；管理员不需要去读源码才知道默认助手能做什么。
- **为什么不提供直接编辑**：内置默认的人设就是全站共享底座（D1），在这里改会影响所有预设。

### D8 审计边界沿用 ADR-0096 D7

预设默认标记的变更与身份切换都不写 `pi_action_log`：它们不是工具写库动作，没有目标表/目标行。身份变更留痕在 `agent_switched_at` 与 `from_*` 列。

## 对本决策前文档的修订

- **ADR-0096 D5**：切换记录从 `pi_session.ext1` 改为 5 个专用列；「不写 transcript entry」的理由（409 快照守卫）继续有效。
- **ADR-0096 D7**：末句「切换记录按 D5 写 `pi_session.ext1` 即可」改为「按 D5 写会话身份列」。
- **ADR-0096 D1 量化段**：原文「只借用其中 1 列存切换记录」改为「借用 5 个专用列」，`ext1`~`ext10` 保持备用。

## 后果

**正面**

- 默认 agent 在管理页可见、可配置（设为默认）、可复制；用户能在对话页切回默认；刷新后下拉显示真实身份。
- `pi_session.ext1` 恢复备用，`pi_agent_preset` 的「至多一条默认」成为 DB 约束而非应用层约定。
- DO 运行路径零改动，切换仍走 `Conversation.configure()` 原子替换。

**代价 / 局限**

- 新增 1 个迁移（1 列 + 1 唯一索引 + 5 列 + 一次数据搬迁）、1 个端点（设为默认）、1 个方法（`clearAgent`）、1 个响应字段组（`state.agent`、`agent-options.defaultPreset`）。
- 默认改动只对「尚未提交过的会话」生效；已在聊的会话按各自快照继续。
- 默认预设含已退役工具名时，新会话首条消息会 400，需要管理员修正预设——这是 fast-fail 的必然代价，选择它而非静默丢工具。
- `ext1` 搬迁不可逆：回滚迁移后切换记录只剩备份。

## 验证方式

- 迁移探针：`node:sqlite` 内存库跑 0221 两遍，断言 ①`pi_session` 5 列存在；②`ext1` 的 JSON 被搬进对应列且 `ext1` 变 `NULL`；③插入第二条 `default_key='default'` 被唯一索引拒绝。
- 单测：默认行设置/读取、默认行禁删禁停用、身份读写与账号隔离、首提交默认解析（伪造 stub 断言 `setAgent` 调用参数）、回默认后 `clearAgent` 写库形状。
- 类型与规范：`npx tsc --noEmit`、`eslint` 改动文件、`node --import tsx scripts/check-adr.ts`、`scripts/check-migrations.ts`。
- 门禁：测试只写不跑，唯一触发是用户手动 `.microfeed-gate-subset`。
