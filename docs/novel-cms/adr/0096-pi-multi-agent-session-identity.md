# ADR-0096: Pi 多 agent 做成「会话内的可变身份」，agent 预设全站共享、超管配置、用户选用

Pi 目前只有一个硬编码身份（`SYSTEM_PROMPT` 写死「你是 microfeed 后台里的个人助手，持有 21 个工具」），没有 agent 管理，也没有多 agent 切换。用户要求三项能力：前端管理 agent tool、前端管理多 agent 切换，且明确「只是把助手的实例切换」「该会话的数据不要因切换实例而丢失」。本决策确定这三项能力落成的形状：**agent 是会话的一个可变身份层，不是独立助手实例；预设全站共享、超管配置、其他用户只能选用；切换经 SDK 的 `Conversation.configure()` 原子替换人设与工具子集，历史 transcript 保留，切换记录写会话字段而非 transcript。**

- 状态：Accepted（2026-11-25 六问 grilling 收敛 + 同日 `/code-review` 双轴核准修 5 硬违规；进入执行）
- 关联：ADR-0077（Pi 独立模块）、ADR-0078（Pi 9 权限页）、ADR-0091（退役判据工具名，工具白名单的依据）、handbook §2.3（多人格 agent 限制的既有记录）、SDK `pi-durable@1.5.x` / `agents@0.33.0`
- 依据：用户 2026-11-25 对话——「只是把助手的实例切换」「数据还是可以共用」「agent 只是在会话层切换」；第 3 问选 C（预设 + 工具勾选）、第 4 问选全站共享超管配置、第 5 问选「看不到配置界面」、第 6 问选「标记但不隔离」。

## 决策

### D1 agent = 会话内的身份层，不分层会话 / 记忆 / 账号 / DO 路由

一个 agent 由两部分构成：人设（`instructions` 字符串）+ 一组启用的工具。它附着在会话上，不是独立的数据域。

- 会话仍是数据的唯一容器：transcript 在 DO 内 SQLite，记忆 / 笔记 / 任务 / 审计按 `owner_user_id` 挂在账号下。切 agent 时这些数据一律不动——这是用户明确要求。
- Do 路由 `pi:<sessionId>` 不变；一个会话始终是一个 DO 实例。
- 账号隔离继续按 `ownerUserId` 闭包，不引入 agent 维度的隔离键。RED LINE #1 不松动。
- **量化**：`pi_session` 现有 21 列，含 `deleted_at`（0203:39）与 `ext1`~`ext10` 预留列；本决策不加 agent 隔离键、不加会话表。切换记录所占的列，**ADR-0098 修订**为 5 个专用列（`agent_preset_id` / `agent_preset_name` / `agent_from_preset_id` / `agent_from_preset_name` / `agent_switched_at`），`ext1`~`ext10` 保持备用。

**明确否掉的方案**：每个 agent 一套独立会话 / 记忆 / 权限 / DO 路由（最初评估的 B「独立助手实例」）。用户纠正后确认不需要——「数据还是可以共用」「agent 只是在会话层切换」。分层会让同一账号的文件在 agent 间不可见，与用户要求相反。

### D2 切换走 SDK 原生 `Conversation.configure()`，工具名必须映射成对象

`agents@0.33.0` 的 `PiHarness.conversation(sessionId)`（`harness/pi/index.d.ts:253`）公开返回 pi-durable 的 `Conversation`；`Conversation.configure(change, context)`（`harness/types.d.ts:766`）提供会话层原子替换。可达路径确认如下，且有三个必须照办的约束：

1. **可达路径**：`PiHarness.conversation(sessionId)` → `Conversation.configure({instructions, modelTools}, context)`。`Context` 从 `@earendil-works/chord/context` 导入，本仓 `providers.ts:424` 已有 `{} as ToolContext` 的执行器桩先例。不要找 `PiHarness.configure()`——它不存在，只有只读的 `agentDefaults()`（`index.d.ts:276`）。
2. **工具名 → 对象映射（硬约束）**：`AgentChange.modelTools` 的类型是 `readonly ToolRegistration[]` 或 `{remove/add}`，**元素必须是工具对象，不是字符串**（`types.d.ts:443-450`）。SDK 内部 `names(items)` 取 `item.name`（`agent.js:169-170`），传字符串数组会得到 `[undefined]`，工具全失。因此预设表存的是**工具名字符串**，装配时必须经 `registry.snapshot().tools()`（`types.d.ts:363-375`）按 `name` 映射回 ToolRegistration 对象后再传。
3. **原子性**：`configure()` 把 `instructions` 与 `modelTools` 写进同一个 `pi.agent` 文档变更（`agent.js:64-67` 的 `applyChange` + doc 写入），不会出现「人设换了工具没换」的半状态。`instructions` 无长度上限（`types.d.ts:451`），空串按「清空」处理，须在 handler 层拒空。
4. `addTools` 的「按名字引用、未注册工具恢复」语义（`agent.d.ts:17-22`）**只属于 addTools，不适用 configure**——不得据此推断 configure 接受字符串。

这让 handbook §2.3 原本标记「需新增 defineExtension + configure()、属于开发任务、未验证」的路径成为可达（SDK API 已逐签名核对），但代价是必须做一层工具名→对象映射。

### D3 三段 prompt 的拆法：共享底座留在 section，人设放 instructions

SDK 的 prompt 渲染顺序是「extension sections → `instructions`」（`types.d.ts:469`）。当前 `SYSTEM_PROMPT`（写死 21 工具清单 + 写库策略 + 时间口径，`registry.ts:86-100`）作为 `pi.tools` 扩展的 section 注入。若切 agent 只换 `instructions`，这段写死 21 工具的 section 仍在，会与新 agent 的工具集矛盾。

因此拆成两层：

- **共享底座 section**：保留通用写库策略、时间口径、检索口径；删掉写死的工具名字清单，改为「当前可用工具由系统按工具自身说明提供」。每个 `defineTool` 自带 `description`，测试断言长度 > 8 字符（`pi-tools-registry.test.ts:91-95`），21 个工具的说明不会因删清单而丢失。
- **每 agent 的 `instructions`**：人设 + 该 agent 的工具使用侧重 + 「忽略与当前身份不符的历史对话」。

**量化**：当前 section 写死 **21** 个工具名；`defineTool` 并集 **22**（对话 21 ∪ 执行器 5 去重 4，`test:136-138`）；只读工具 **14** 个标 `replay:"safe"`。拆层后 section 内工具名数量从 21 → 0。

### D4 agent 预设全站共享，超管配置，其他用户只用

- 新增第 10 个权限页「Agent 管理」+ 2 个权限码（`content:pi-agents:read` / `content:pi-agents:manage`）。权限码**四镜像**同批 + 快照重算 + `AdminPageGuards.ts` 登记：①`src/shared/Constants.ts`（当前 `CONTENT_PI_*` **19** 条，:352-370）②`src/server/rbac/seed.ts`（19 条，:93-111）③migration（0206:66-106 的 18 + 0210:39-45 的 2 − 0218:49-51 的 1 = 19）④`src/shared/RbacPermissionDocs.ts`（:582-678）。外加 i18n 两份各 2 键。新增后 Pi 权限码 **21** 条。
- 预设表不带 `owner_user_id`：全站一份，超管 CRUD。普通用户在 chat 页只看到 agent 下拉选用，看不到人设文本与工具勾选（用户第 5 问选 A）。
- 普通用户选用 agent 时，该 agent 的工具照常工作。「看不到」仅指配置界面不可见，不是砍掉工具能力。
- **软删与悬垂**：预设表带 `deleted_at`，删除走软删。会话侧存的是 `instructions` + 工具对象快照（`pi.agent` 文档），不回读预设表，因此删预设不产生悬垂引用；已切到该预设的会话继续按快照工作。

### D5 切换记录写会话字段，不写 transcript entry

切换时把「从哪个 agent 切到哪个 + 时间」写进会话行，**不往 transcript 追加 entry**。历史消息全文保留、仍注入上下文。不做按 agent 的历史过滤，也不清空上下文——用户第 6 问选 A，理由是「数据不要因切换丢失」。

> **ADR-0098 修订**：记录不再写 `pi_session.ext1`（用户要求备用列不占用），改为 5 个专用列 `agent_preset_id` / `agent_preset_name` / `agent_from_preset_id` / `agent_from_preset_name` / `agent_switched_at`；本节的「不写 transcript entry」「覆写单值」「两条守卫判据不受影响」三条理由继续成立。

- **为什么不能写 transcript**：`src/pages/[adminPath]/ajax/pi/[sessionId]/state.ts:32` 有守卫 `if (session.lastOperationId && entries.length === 0)` → 409 `transcriptMissing`（快照恢复后对话丢失的判据）。若切换标记写成 transcript entry，快照恢复导致 transcript 全丢时 entries 仍有这条标记，`length !== 0`，409 守卫被掩盖——数据不完整会被静默吞掉。写 `ext1` 不碰 entries，判据不受影响。
- **增长上限**：transcript entry 只增不删，若每次切换 +1 条会无限增长；写 `ext1` 是**覆写单值**，切换记录恒为 1 条，无增长问题。
- **第二判据不受影响**：`transcript_epoch` 在 DO storage（`PiAssistant.ts:38` 的 `EPOCH_KEY`），与 `pi_session.ext1` 无关。
- **已知风险**：跨 agent 上下文污染（写作助手的旧对话影响中医助手判断）。缓解靠 D3 的 `instructions` 里写明「忽略与当前身份不符的历史对话」。
- **演进路径**：若实测污染严重，再加消息级 agent 标签 + 历史过滤（问题 6 的 B 方案），属于平滑升级，不需推翻本决策。

### D6 工具名白名单在 handler 层校验，不在测试层兜底

预存的 `tool_names` 字符串数组必须是 `PI_TOOL_NAMES`（21）∪ `PI_EXECUTOR_TOOL_NAMES`（5）= **22 个唯一工具名**的子集。校验落在 create/update handler 的 Zod schema（正面清单），传已退役工具名（如 ADR-0091 删的判据相关名）直接 400，不让坏数据进库。当前只有 `pi-tools-registry.test.ts:70-75` 在测试层校验名单一致性——那兜不住运行时写入。

### D7 审计边界

`pi_action_log` 当前为纯只读追溯（ADR-0095，在途 0218）：11 列、flag 5 值（`Pi.ts:752-758`）、KEEP 2000 条、快照列 7/4/7/7（`action-log.ts:47-52`）。`configure()` 的切换属于会话配置变更，**不写 pi_action_log**——它不是工具写库动作，没有目标表/目标行可记；切换记录按 D5 写会话身份列（ADR-0098 修订后的 5 个专用列）。编辑器二次写守卫（`handlers.ts:589-594`）不覆盖 configure 路径，因为切换不是任务状态回退。

## 后果

**正面**

- 三个用户诉求（前端管理 agent tool / 多 agent 切换 / 切换不丢数据）收敛到一套数据（agent 预设）+ 一条可达 SDK 路径（`Conversation.configure()`）+ 一个权限页。
- 不动会话模型、不动 DO 路由、不动账号隔离，6 条 RED LINE 全部保持。
- 从「单 agent 硬编码」到「多 agent 可配置」的演进不破坏既有会话。

**代价 / 局限**

- 新增 1 个权限页 + 2 个权限码（四镜像 + 快照 + 守卫登记 + i18n 2 语言 × 2 键），以及预设表与 3 个 handler（参照 provider CRUD 的 `index` / `[id]` / `[id]/toggle`）。
- 必须做一层工具名→ToolRegistration 对象映射（D2），不能把字符串直接传给 configure。
- 跨 agent 上下文污染是可接受但未消除的风险，靠 prompt 缓解，无自动隔离。
- 全站共享预设意味着普通用户无法自定义人设；账号私有预设（问题 4 的 A）被否，若后续有个人化诉求需另开决策。

## 验证方式

- SDK 事实核对（行号会漂移，以类型名为锚点）：`harness/pi/index.d.ts:253`（`conversation()`）、`harness/types.d.ts:443-450`（`AgentChange.modelTools` 类型）、`:766`（`Conversation.configure()`）、`harness/agent.js:169-170`（`names()` 取 `.name`）、`harness/types.d.ts:363-375`（`RegistrySnapshot.tools()`）、`:469`（section → instructions 顺序）。
- 项目事实核对（`src/pages/[adminPath]/ajax/pi/[sessionId]/state.ts:32` 的 409 守卫；`migrations/0203_seed_pi.sql:28-53` 的 pi_session 列；`src/shared/Constants.ts:352-370` 的 19 权限码）。
- 门禁：测试只写不跑；唯一触发是用户手动 `.microfeed-gate-subset`。
- 端到端需在 `wrangler dev --remote` 验证（本地 miniflare 无 `env.AI`），与 handbook「未验证项」同路径。
