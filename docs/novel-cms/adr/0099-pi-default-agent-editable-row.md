# ADR-0099: Pi 默认助手落成可编辑的真实预设行

ADR-0098 D7 把默认助手做成「管理页首位的合成只读条目」：`id=""`、`builtin=true`、人设取共享底座、工具取全量 21 个，只提供只读查看与「复制为预设」。这让默认 agent 在管理页可见，但也带来一个直接的产品缺口——**想把默认助手的工具收窄或加一段人设，管理员改不了它**，只能另建一条预设再设成默认，然后逐用户通知切换。用户 2026-11-25 明确要求：默认可以修，只禁止删除。本决策确定：**默认助手落成 `pi_agent_preset` 里的一条真实行，人设、描述、工具都可编辑；只保留「不能停用、不能删除」两条限制。**

- 状态：Accepted（2026-11-25 用户指令「默认,可以修,这些内容需要调整的.只禁止不可删除」；同日实现）
- 关联：ADR-0098（本决策推翻其 D7，并修订 D5 关于「预设 CRUD 拒空串」的表述）、ADR-0096（共享底座 `SYSTEM_PROMPT` 与工具名真源）、`migrations/0219_schema_pi_agent_preset.sql`（表结构）、`migrations/0222_data_pi_default_agent_row.sql`（本次迁移）
- 依据：用户 2026-11-25 对话——「默认,可以修,这些内容需要调整的.只禁止不可删除」

## 决策

### D1 默认助手是一条真实行，不再由 handler 合成

迁移 0222 往 `pi_agent_preset` 插一条 `id='pi-default'`、`default_key='default'` 的行；`listAgentPresetsHandler` 直接返回库内行，`PiAgentPreset.builtin` 字段删除。

- **为什么不在 handler 里合成**：合成条目没有 id，编辑、停用、删除三个动作都得为它单开分支；落成真实行后，管理页只有一种对象，编辑链路复用既有 `PATCH /ajax/pi/agents/[id]`。
- **不覆盖运营已有的默认**：`WHERE NOT EXISTS (SELECT 1 FROM pi_agent_preset WHERE default_key = 'default')`。判据不带 `deleted_at`——唯一索引是全量唯一，软删行仍占槽位，再插会撞索引。
- **存量与全新站点一致**：迁移对两者都执行，插不出差异；单测库不预置这条行，需要它的用例自己插（`seedDefaultRow`），避免测试依赖迁移顺序。
- **默认行的初始内容**：`name='默认助手'`、`description=''`、`instructions=''`、`enabled=1`。空人设附加段 = 只用共享底座，与迁移前的内置默认行为等价。

### D2 工具作用域用 `tool_scope` 列表达「跟随全量」

`pi_agent_preset` 加 `tool_scope TEXT NOT NULL DEFAULT 'custom'`：`'all'` 忽略 `tool_names`、取 `PI_TOOL_NAMES` 当前全量名单；`'custom'` 用 `tool_names` 的显式 JSON 数组（含 `'[]'` 零工具）。默认行写 `'all'`。

- **为什么不写 `tool_names = NULL`**：该列是 `NOT NULL DEFAULT '[]'`（0219），去约束要重建表。
- **为什么不用魔法值（如 `'*'`）**：读侧要特判、写入侧要绕开白名单校验，两处都靠约定；显式列让「跟随全量」成为可查询的状态。
- **为什么默认行不抄 21 个工具名**：`PI_TOOL_NAMES` 是真源，抄一份进库就是第二个真源；以后加第 22 个工具，抄过的那份不会跟着变，默认助手会静默少一个工具。
- **只改名字不冻结清单**：`updateAgentPreset` 在 `patch.toolNames === undefined` 时整条 SQL 不碰 `tool_names` 与 `tool_scope`，默认行保持 `'all'`；一旦显式提交工具清单，作用域切 `'custom'`，库里存的就是管理员看到的那份。
- **替代方案与量化**：重建表去 `NOT NULL`（1 张表全量复制 + 3 个索引重建，风险最高）；魔法值 `'*'`（0 列新增，2 处特判）；`tool_scope` 列（1 次 `ADD COLUMN`，1 处读分支）。选第三。

### D3 人设附加段允许空串

`piAgentPresetCreateSchema.instructions` 从 `.min(1)` 改为纯 `.max(PI_AGENT_INSTRUCTIONS_MAX)`。

- **为什么必须改**：默认行的附加段就是空串，管理员若只改工具、不动人设，提交会因 `min(1)` 直接 400——这正是「默认可以修」的主要场景。
- **语义**：`instructions` 是叠加在共享底座之上的补充段，不是完整人设。空串 = 只用底座。
- **`buildAgentChange` 的空段处理**：附加段为空时只写身份守卫，不留前导空行。

### D4 只禁停用与删除

`toggleAgentPresetHandler` 对 `enabled: false` 的默认行返回 400；`deleteAgentPresetHandler` 对 `isDefault` 行返回 400。编辑（名字、描述、人设、工具）全部放行。

- **为什么禁停用**：默认行被停用后，新会话首条消息取到一条 `enabled = 0` 的预设，`applyDefaultAgentIfNeeded` 会跳过它 → 默认身份静默消失。停用等价于删除，一起禁。
- **为什么不禁编辑**：编辑不改变「默认指向谁」，只是改这条预设的内容；这正是用户要的能力。

### D5 管理页只保留一种卡片

`PiAgentsTab` 删除只读弹窗、`builtin` 徽标、「复制为预设」与 `label()` 分支；默认行的操作区只有「编辑」，「设为默认」「启用/停用」「删除」不渲染（端点同样拒绝）。

- **文案调整**：`pi.agents.defaultLocked` 改为「当前默认：人设与工具都可改，但不能停用或删除」；`instructionsHint` 补「留空则只用底座」。
- **新建从空工具集开始**：避免新建时顺手带上全部写库工具。
- **删除的 i18n 键**：`builtinName` / `builtinBadge` / `builtinHint` / `builtinReadonly` / `copyFromBuiltin` / `view`（6 个，双语各一份）。

### D6 对话页下拉不含默认行

`listAgentOptions` 的 SQL 加 `AND default_key IS NULL`；`listAgentOptionsHandler` 不再返回 `defaultPreset`；`PiChatTab` 删掉该状态与「默认助手 · <名称>」的拼接，首项固定为「默认助手」。

- **为什么不保留**：默认行是真实行且 `enabled = 1`，不排除的话下拉会同时出现首项「默认助手」与名为「默认助手」的预设行，两项内容完全相同；若保留「· 名称」后缀，默认行名就叫「默认助手」，会拼成「默认助手 · 默认助手」。
- **代价**：ADR-0098 加的 `agent-options.defaultPreset` 响应字段随之删除；「当前默认是谁」改由管理页的「当前默认」徽标承载。
- **回显不受影响**：会话身份列若指向默认行，`selectedAgentId` 在下拉里找不到该项，回落到首项「默认助手」——配置与默认行一致，视觉正确。

## 对本决策前文档的修订

- **ADR-0098 D7 整体推翻**：合成只读条目 → 真实可编辑行。
- **ADR-0098 D5 里「预设 CRUD 仍拒空串」**：不再成立，见 D3。`DELETE /ajax/pi/[sessionId]/agent` 回内置默认仍传空 `instructions`（SDK 按清空处理），语义不变。
- **ADR-0096 D1 量化段**：`pi_agent_preset` 新增 1 列（`tool_scope`）+ 1 行预置数据。
- **ADR-0098 D2/D4 的 `agent-options.defaultPreset`**：删除，见 D6。

## 后果

**正面**

- 管理员可以直接改默认助手的人设、描述与工具子集，不必先建预设再通知用户切换。
- 管理页只有一种对象（真实行），编辑/启停/删除三条链路共用一套 handler，少一个虚拟 id 分支。
- 默认行工具跟随 `PI_TOOL_NAMES`，新增工具自动获得，无第二份名单。

**代价 / 局限**

- 新增 1 个迁移（1 列 + 1 行数据）；存量站点升级后管理页会多出「默认助手」一条行，且新会话首条消息会多一次 `setAgent` 调用（configure 一次，行为等价）。
- 默认行一旦被显式改过工具，作用域变 `'custom'`：此后新增工具它不会自动获得，需管理员再勾一次。这是「显式提交即快照」的必然结果。
- `tool_scope` 与 `tool_names` 存在组合不一致的可能（`'all'` 配非空名单），由写入侧保证不产生；读侧只认 `tool_scope`，不看 `tool_names` 是否为空。
- 回滚只能删 `pi-default` 行并 DROP 列；若运营已把别的预设设为默认，回滚后默认指针落在那条预设上，不自动回到内置。

## 验证方式

- 迁移探针：`node:sqlite` 内存库跑 0222 两遍，断言 ①`tool_scope` 列存在且存量行默认 `'custom'`；②默认行插且仅插一条；③已有 `default_key='default'` 的库跳过插入；④`tool_scope='all'` 时不依赖 `tool_names`。
- 单测：`pi-agent-preset.test.ts` 新增 5 个用例——作用域 `all` 读回全量名单、默认行可改名字与人设、只改名字不冻结工具清单、显式提交工具后转 `custom`、默认行仍禁停用禁删。
- 类型与规范：`npx tsc --noEmit`、`eslint` 改动文件、`scripts/check-adr.ts`、`scripts/check-migrations.ts`、`scripts/check-i18n.ts`。
- 门禁：测试只写不跑，唯一触发是用户手动 `.microfeed-gate-subset`。
