# ADR-0100: Pi 共享底座人设改为可在线维护的配置

共享底座人设 `SYSTEM_PROMPT` 此前硬编码在 `src/server/pi/tools/registry.ts`（9 行常量），叠加给全站所有 agent。这让「调一段系统级人设」变成一次代码改动 + 重新部署，上线后运营无法自行维护。用户 2026-11-25 明确质疑：「上线后难道每次调整都要重新部署吗」。本决策确定：**底座人设落成库内单行配置，管理员在后台改文本保存即生效，免部署；库无行时回落代码常量，存量站点升级后行为不变。**

- 状态：Accepted（2026-11-25 用户拍板方案 A1「底座人设数据化」并指令进入执行；同日实现）
- 关联：ADR-0099（默认助手真实行，其附加段叠加在本底座之上）、ADR-0097（底座人设不下发给普通角色的权限边界）、`migrations/0223_schema_pi_agent_base_persona.sql`（本次迁移）
- 依据：用户 2026-11-25 对话——「上线后.难道每次调整都要重新部署吗」→ 拍板「A1 进入执行」

## 决策

### D1 底座人设存单行配置表

新表 `pi_agent_base_persona`：`id TEXT PRIMARY KEY`（固定 `'base'`）、`instructions TEXT NOT NULL`、`updated_at TEXT NOT NULL`。读写走新文件 `src/server/pi/base-persona-store.ts`（`getBasePersona` / `updateBasePersona`）。

- **为什么单独建表而非复用 `pi_agent_preset`**：底座不是 agent，塞进 agent 表要么加一行伪记录、要么加 `default_key='base'` 之类的特判值，读侧与唯一索引都要为它开分支。单行表语义干净，且只有一列业务字段，不值得为此复用一张 10 列的表。
- **为什么单行 UPSERT 而非 INSERT/DELETE**：`ON CONFLICT(id) DO UPDATE` 一条语句完成首次写入与后续更新，不需要「先查有没有再决定 INSERT 还是 UPDATE」的两步。

### D2 库无行时回落代码常量，迁移不插初始值

`getBasePersona` 在库无行时返回 `null`；调用方（`installPiTools`、`listAgentPresetsHandler`）用 `?? SYSTEM_PROMPT` 回落到 `registry.ts` 的代码常量。迁移 0223 只建表、不插行。

- **为什么不在迁移里把常量文本抄进库**：抄一份进库就是第二个真源——以后改代码常量，存量站点库里的副本不会跟着变，两边静默分叉。回落机制让「从未保存过」的站点永远跟代码走。
- **存量站点升级后行为不变**：迁移建空表 → 读到 `null` → 回落常量，与升级前完全一致。管理员第一次点保存才 UPSERT 写入库。
- **「清空」与「从未保存」语义不同**：管理员保存空串 → 库有行、值为 `''` → 读到空串（**不**回落），此后所有 agent 只用各自附加段。这是主动清空，不是缺省。单测分别锁死两种情形。

### D3 `installPiTools` 改 async，装配时读一次存闭包

`installPiTools(registry, db, ownerUserId)` 从同步改 `async`，内部 `await getBasePersona(db)` 一次，结果存进 section 回调闭包；`PiAssistant` 构造的 harness 回调相应 `await installPiTools(...)`。

- **为什么在装配时读而不是每次 configure 读**：section 回调由 SDK 在每次对话请求时调用，若回调里查库则每个请求多一次读。装配时读一次，回调闭包捕获字符串，仍是同步返回，零额外请求。
- **改动时效**：底座改后对**新建的 DO 实例**立即生效（下次装配读新值）；已在运行的 DO 实例持旧闭包，直到该实例被回收重建。这与模型/工具配置的生效时机一致，不额外做热刷新。

### D4 底座人设只在超管端点下发

`GET /ajax/pi/agents`（守 `content:pi-agents:read`，仅超管）的响应带 `basePrompt` 字段，值为当前生效底座（库值或回落常量）。对话页下拉窄端点 `GET /ajax/pi/agent-options`（守 `content:pi-chat:read`，编辑角色可用）**绝不带该字段**。写入走新端点 `PATCH /ajax/pi/base-persona`（守 `content:pi-agents:manage`）。

- **为什么重申这条**：ADR-0097 已确立「人设不下发普通角色」，底座人设是人设的一种，同受约束。窄端点若顺手带 `basePrompt`，等于让编辑角色读到全站系统级人设。单测显式断言 `"basePrompt" in options响应 === false` 守住。
- **为什么写入单开端点而非复用预设 PATCH**：底座不是预设行，没有 id，复用 `PATCH /ajax/pi/agents/[id]` 要为「无 id」开特判。单开 `PATCH /ajax/pi/base-persona` 路由与语义一一对应。

### D5 UI 用页面顶部独立卡片，不用编辑弹层

`PiAgentsTab` 在列表上方加「共享底座人设」卡片：超管见 Textarea + 保存按钮，只读角色见纯文本。编辑弹层里保留一个只读 `<details>`「查看共享底座人设」，文案指向顶部卡片。

- **为什么放顶部而非某个 agent 的编辑弹层**：底座是全局的，叠加给所有 agent，放在任何单条预设的弹层里都会让人误以为是那条预设专属。顶部独立卡片与下方「每条 agent 预设」列表在视觉上分清「全局一份」与「每条一份」。
- **弹层里为何还留只读展示**：编辑某条预设时，管理员需要对照「附加段 + 底座」的合成效果，就地只读展示省一次滚动到顶部。

## 后果

- 正面：底座人设上线后可在线调，运营自主，免部署；单一真源仍是「库值优先、常量兜底」，不会因数据化产生分叉副本。
- 代价：`installPiTools` 由同步变异步，DO 装配路径多一次点查（单行主键等值查，成本可忽略）；底座改后对运行中的 DO 实例不即时生效，需等实例重建（与既有模型配置生效时机一致，不额外处理）。
- 不变：`SYSTEM_PROMPT` 常量保留在 `registry.ts` 作为回落默认值，仍是「从未保存」站点的有效真源。
