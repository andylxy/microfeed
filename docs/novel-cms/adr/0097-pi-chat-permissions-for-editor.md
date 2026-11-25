# ADR-0097: Pi 对话两码向编辑角色开放，配置类码与预设读取保持超管

ADR-0096 把多 agent 会话做成「预设全站共享、超管配置、用户选用」，但实现时全站 21 个 Pi 权限码（`src/shared/Constants.ts:353-374`）只授 `super_admin`（走 `*` 通配），`EDITOR_PERMISSIONS`（`src/server/rbac/seed.ts:151-212`）里 0 个 `pi-` 码。结果是普通用户登录后台看不到 Pi 分组，「其他用户只能选用」这条设计不可达：选不了 agent，也发不了指令。本决策确定开放范围：**只把对话两码（`content:pi-chat:read` / `content:pi-chat:manage`）加入 `EDITOR_PERMISSIONS`，其余 19 码保持超管专属；agent 预设的读取另开一个只返三字段的窄端点给对话页下拉，不下发 `content:pi-agents:read`。**

- 状态：Accepted（2026-11-25 用户拍板方案 A）
- 关联：ADR-0096（多 agent 会话身份，本决策补它的授权缺口）、ADR-0078（Pi 9 权限页）、ADR-0053（权限快照 `ext_user_permissions`）
- 依据：用户 2026-11-25 在「授权模型 A / B / C」三选一中答 `A`；上一轮 `/code-review` 遗留的唯一未闭环项。

## 决策

### D1 只开两码：`content:pi-chat:read` + `content:pi-chat:manage`

开放集取「能让普通用户完整用一次对话」的最小交集：

| 码 | 会话列表 / state | 6 条写端点 | 侧栏 Pi 分组 | 对话页 |
| --- | --- | --- | --- | --- |
| 只给 `:read` | 可读 | 全 403 | 显示 | 打开后无法发指令 |
| 两码都给 | 可读 | 可用 | 显示 | 完整可用 |

`content:pi-chat:manage` 在 `src/pages/[adminPath]/ajax/pi/index.ts:14` 的注释里已被定为「写走 manage」，覆盖新建会话、提交指令、continue、切模型、切 agent、删除 / purge 六类写操作。只给 read 会让页面打得开但每个按钮都 403，比不给更差，所以两码同批下发。

`EDITOR_PERMISSIONS` 从 22 条增至 24 条；`readonly` 角色与 editor 共用同一份列表（`seed.ts:228`），因此同样增加 2 条。其余 19 个 Pi 码（记忆 / 笔记 / 项目 / 任务 / 提醒规则 / 审计 / 待确认 / AI 提供商 / 用量 / Agent 管理）保持只授 `super_admin`。

### D2 不下发 `content:pi-agents:read`，改开窄端点 `/ajax/pi/agent-options`

对话页的 agent 下拉原直接调 `GET /ajax/pi/agents`（`PiChatTab.tsx:332`），该端点由 `CONTENT_PI_AGENTS_READ` 守。若把该码一并给 editor，会同时打开两扇门：

1. **人设外泄（硬阻断理由）**：`listAgentPresets` 的 SELECT 取 `id, name, description, instructions, tool_names, enabled, created_at, updated_at` 八列（`agent-preset-store.ts:19-25`），handler 还把 `availableTools` 22 个工具名一并返回（`agent-preset-handlers.ts:46-51`）。下发 read 后，任何 editor 一次 GET 就能读到全站每个 agent 的完整人设文本与工具清单——ADR-0096 D4 明确「普通用户在 chat 页只看到 agent 下拉选用，看不到人设文本与工具勾选」，用户在第 5 问选的也是「看不到配置界面」。两者直接冲突。
2. **页面可见性偏差**：`page_pi_agents` 节点的 `entry_code` 就是 `content:pi-agents:read`（`migrations/0219_schema_pi_agent_preset.sql:53`），下发该码会让 editor 的侧栏多出一项「Agent 管理」。只读用户点进去虽看不到写按钮（`PiAgentsTab.tsx:157,192` 按 `canManage` 显隐），但仍是一个配置界面。

因此对话页下拉改走新端点 `GET /ajax/pi/agent-options`：

- 守卫：`CONTENT_PI_CHAT_READ`（editor 已有，不需要新码）。
- 响应：`{entries: [{id, name, description}]}`，3 字段。`enabled = 1 AND deleted_at IS NULL` 在 SQL 里过滤（下拉只该看到可用项），不返回 `instructions` / `toolNames` / `availableTools` / 时间戳。
- 与全量 GET 的差别：全量端点保留 `content:pi-agents:read` 守卫、8 字段照旧、`PiAgentsTab` 编辑表单继续用它回填，一行不动。

**明确否掉的方案**：同一个 `GET /ajax/pi/agents` 按权限裁剪响应（有 manage 返全字段、只有 read 返 3 字段）。否掉的理由是它让一个端点有两种响应形状，OpenAPI 契约要写 union，且 editor 侧栏仍会多出「Agent 管理」页（`entry_code` 不变），D4 的「看不到配置界面」只做到一半。代价是新增 1 个端点文件 + 1 个 store 窄查询 + 前端 1 处 URL 改动。

### D3 存量站点由迁移补授权，读侧靠快照

`seed.ts` 只在首次 seed 时生效，已有站点的角色授权存在 `ext_role_permissions`。迁移 `0220_data_grant_pi_chat_to_editor.sql` 做三件事：

1. 给 `r_editor` / `r_readonly` 各补 2 行 `ext_role_permissions`（`INSERT OR IGNORE` + `WHERE EXISTS (SELECT 1 FROM ext_roles WHERE id = ?)` 守卫，角色不存在时不写，与 0079 的范式一致）。4 行上限。
2. 重算这两个角色全部成员的 `ext_user_permissions`（`DELETE` + `INSERT … SELECT` 聚合，与 `snapshot.ts:203-231` 的 `refreshRoleMembersSnapshotStatements` 等价，限定 `role_id IN ('r_editor','r_readonly')`）。不重算就是「库里有授权、读侧还是旧的 403」。
3. 不动 `ext_permission_nodes`：两个码的 code 叶子已由 0206 挂在 `page_pi_chat` 下，`page_pi_chat` 的 `entry_code` 就是 `content:pi-chat:read`，侧栏显隐自动跟随。

### D4 越权边界与成本

- **数据隔离不变**：Pi 的记忆 / 笔记 / 任务 / 审计全部按 `owner_user_id` 过滤（RED LINE #1），editor 用 Pi 只能读写自己名下的行，没有跨账号读写路径。
- **工具能力照旧**：21 个对话工具在 editor 会话里全部可用（含写库工具），每次写库动作写 `pi_action_log`（`source` / `actor` / 目标表 / 目标行）。ADR-0096 只约束「谁能改 agent 配置」，不约束工具本身。
- **成本**：editor 发起的对话按 `owner_user_id` 计入 `pi_usage`，超管可在用量页按 owner 查。这是把 AI 调用额度开放给编辑角色的直接代价，用户已接受（方案 A 即放开对话能力，否则功能不可用）。
- **配置面零开放**：`pi-agents:manage` 仍只授超管；editor 拿到的是 `pi-chat:*` 两码，删预设、改人设、勾工具全部 403。

## 后果

**正面**

- ADR-0096 的「其他用户只能选用」从设计变成可用：editor 登录即有 Pi 分组 → 对话页 → agent 下拉 → 选一个预设开始对话，链路 4 步全部走通。
- 人设文本与工具清单保持零外泄：下拉端点只返 3 个展示字段。
- 授权模型保持简洁：不加新权限码（21 个不变），不拆「选用」专用码——D2 的窄端点用已有的 `pi-chat:read` 就够。

**代价 / 局限**

- 新增 1 个端点（`/ajax/pi/agent-options`）+ 1 个 store 查询 + 1 个前端 URL 常量，共 4 处代码；这是换取「人设不外泄」的最小成本。
- editor 的 AI 调用消耗可被审计但不可拦截：`pi_usage` 是事后记账，没有配额闸门。若后续要限额，需另开决策加配额表与预检。
- `seed.ts` 与迁移 0220 是两条路径（新装 / 存量），改授权时必须同批改，漏改任一处会让新装与存量站点权限不一致。

## 验证方式

- 授权生效：`SELECT role_id, permission_id FROM ext_role_permissions WHERE permission_id IN ('p_content_pi_chat_read','p_content_pi_chat_manage')` 命中 `r_editor` / `r_readonly` 各 2 行；`ext_user_permissions.codes` 含两码(token 数 +2)。
- 快照一致性：迁移后 `ext_user_permissions` 行数与 `ext_user_roles` 的账号集合相同（DELETE+INSERT 聚合覆盖两个角色成员）。
- 人设不外泄：以 editor 身份 `GET /ajax/pi/agent-options` 的响应键集合为 `entries[].{id,name,description}`，无 `instructions` / `toolNames`；`GET /ajax/pi/agents` 对 editor 返回 403。
- 门禁：测试只写不跑，唯一触发是用户手动 `.microfeed-gate-subset`。
