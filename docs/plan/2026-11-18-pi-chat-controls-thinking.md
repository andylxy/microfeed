# 功能：Pi 对话页第五期（项目下拉/输入控件 + 思考与回复分离 + 日志修正）

- **状态**：✅已完成
- **日期**：2026-11-18
- **触发**：用户「继续优化功能」3 项：①模型选择控件与输入框改用项目现成控件；②查清"选了 sensenova-6.8-flash-lite 却请求默认 glm-4.7-flash"与"buildModels 有 60 个模型、添加提供商只有 1 个"；③AI 回复气泡乱码/不相关，能否显示思考与回复数据。
- **关联**：`2026-11-18-pi-chat-model-selector.md`（模型下拉首版）、`2026-11-18-pi-chat-bubble-composer-fix.md`（第四期气泡/composer）。本文件只记第五期追加。

## 根因（读码 + 实测 transcript/D1 定位）

| # | 现象 | 根因 |
|---|---|---|
| 2a | 日志里请求的是 `@cf/zai-org/glm-4.7-flash`，以为选 sensenova 没生效 | `PiAssistant.construct` 打 `modelId: env.PI_MODEL_ID`、`submitPrompt` 打 `model: this.model` —— 两者都是**构造期兜底默认**，不是本次实际模型。实测 D1 会话 `jWy8ClCHRLV`（22:29）`model_id=sensenova-6.8-flash-lite`，其 DO transcript assistant 条目 `provider=snv68fl, model=sensenova-6.8-flash-lite`，选择其实生效。缺的是「实际生效模型」日志。 |
| 2b | buildModels 日志出现 ~60 个模型 | `providers.ts` 的 `buildModels` 调 `createAI().provider`，该 provider 自带 Cloudflare 目录（19 个 Workers AI + 59 个 AI Gateway，去重后约 60），绝大多数只是注册进 registry、不会被路由。日志 dump 全量 `getModels()` 造成「配了 60 个」的误读。 |
| 2c | 添加到提供商只有 1 个 | D1 `pi_ai_provider` 只有 1 行（`snv68fl` / sensenova-6.8-flash-lite）；每行 `createProvider` 只注册 `models:[{id: row.modelId}]` 一个模型。下拉 `listModelChoices` = Workers AI 默认 1 + 启用的第三方 1 = 2 项。与 60 个 registry 目录是两个概念。 |
| 3 | 气泡乱码/不相关 | assistant 的 `content` 是块数组（`thinking` / `text` / `toolCall`）。旧 `PiAssistant.messageText` 无差别取所有块的 `.text` 字段：`thinking` 块无 `.text` 整段丢失，`toolCall` 块被忽略，只剩碎片 `text`。实测工具调用失败循环里 sensenova 的 `text` 块本身是乱码（工具名 `taskList这台设备`、正文 `予予予予辉煌的`）， Workers AI glm 会话输出正常。渲染侧无区分放大了观感。 |

## 决策与落点

| 项 | 实现 |
|---|---|
| ① 下拉控件 | `PiChatTab` 模型选择由原生 `<select>` 换 `AdminSelect`（项目 base-ui Combobox 封装，可搜索）：`modelSelectOptions` 首项「自动」+ 全站模型，value 用对象，onChange 回调 `pickModel(option.value)`。 |
| ① 输入框控件 | 原生 `<textarea>` 换项目 `Textarea`（`@/components/ui/textarea`），保留 `border-0 / focus-visible:ring-0 / shadow-none` 无蓝框样式。该组件原为函数组件、React 18 下 ref 不透传，补 `React.forwardRef` 后才保住 composer 自动增高与聚焦（对其余 9 处既有用法向后兼容）。 |
| ② 日志修正 | `PiAssistant.construct` 的 `modelId` 更名 `defaultModelId` 并注释「非实际模型」；新增 `appliedModel` 实例字段，`ensurePreferredModel`/`setModel`/`setAutoModel` 每次真正 `setModel` 后写入；`submitPrompt` 改打 `model: appliedModel` + `defaultModel`。新增 `restoreSessionModel` 日志（DO 重建后按 D1 恢复选择）。 |
| ② 60 模型澄清 | `buildModels` 日志由 dump 全量 `getModels()` 改为 `registryCount`（目录规模）+ `routable`（Workers AI 默认 + 启用第三方，即 `modelTargets` 同源），两者分开打印。 |
| ③ 思考分离 | `PiEntry` 加 `thinking: string`（正文只含 `text` 块）；`PiAssistant.messageParts` 按 `type` 分块提取，`toolCall` 整块丢弃；前端 assistant 气泡按用户选择的**折叠**方式显示思考（`<ThinkingBlock>` 默认收起，灰色小字，带展开/收起按钮 + 2 个双语键），正文仍走 markdown，思考为空则不渲染。 |

| ④ 轮询日志补模型 | `readState(owner, sessionModelId?)` 从 state 端点接收 D1 `pi_session.model_id`（下拉选中值）；`piDebug("readState")` 增打 `selectedModelId` / `appliedModel` / `defaultModelId` / `prefModelApplied` 四个字段。不改返回值 `PiAgentState`（纯诊断增强），仅 `DEBUG=1` 生效。 |

- 不改：provider 配置（保留 sensenova，用户可自行下拉切换对比）、fallback 路由策略、AdminPageGuards / 权限码 / D1 / 迁移 / API schema。
- 分层：`PiEntry` 改 shared 让两侧同时编译报错；server 只做数据提取；前端只读 shared 类型，不 import server，符合 AGENTS.md §3 三条铁律。

## 影响面

- 改 8 文件：`src/components/admin/pi/PiChatTab.tsx`、`src/components/ui/textarea.tsx`、`src/server/pi/PiAssistant.ts`、`src/server/pi/providers.ts`、`src/shared/Pi.ts`、`src/shared/i18n/{zh-CN,en}.ts`、`tests/worker/pi-assistant.test.ts`。
- 新增 2 个双语键：`pi.ui.thinkingToggle` / `pi.ui.thinkingHide`。
- D1 查询：无新增查询（`buildModels` 调试日志复用已在 scope 的 `rows`，未额外调 `modelTargets`）。

## 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`。
- [x] 写出对应测试（不运行）：`tests/worker/pi-assistant.test.ts` 新增 2 例（分块分离 / 字符串内容）。
- [x] 只读探针：`git diff --check` 干净；D1 `pi_ai_provider` 实测 1 行、目标会话 `model_id=sensenova-6.8-flash-lite`、DO transcript 实际 `provider=snv68fl`（证明选择生效、日志误导）。

## 完成记录（做完后补，必须绑真实证据）

- 实际改动文件：8 个（见上「影响面」）。
- 证据：
  - 改动文件 diff：`git diff --stat` 对本轮 8 文件有输出（累计含前序会话改动）；本轮逐文件改动见上面「决策与落点」表。
  - 测试 / 构建：用户本轮未触发门禁，未运行 `yarn test` / `typecheck` / `check`（遵守「门禁只由用户手动触发」）。
  - 只读探针：`git diff --check` 无输出；D1 + DO transcript 探针数字见「验证」段。
- 结果：3 项全部处理——控件换成项目现成实现并保住无蓝框；日志不再把兜底默认误报成实际请求、60 模型与 1 provider 的关系已澄清；思考按折叠块与正文分离显示。
- 遗留：乱码根因是 sensenova-6.8-flash-lite 模型本身在 19 工具 + 长 system prompt 下的输出退化，代码侧无法消除；按用户选择保留该 provider，可自行在下拉切换对比。未跑用户门禁；未做 CDP 真浏览器验证（本轮用户未要求）。

## 追加：readState 打印当前选中模型（23:32 用户要求）

- 触发：23:21:14 日志 `readState {"busy":false,"runFailure":{"reason":"model_error","detail":"Error: internal error; reference = hth..."}}`，用户选中默认 `glm-4.7-flash` 报错，要求把当前选中模型打出来。
- 落点：`src/server/pi/PiAssistant.ts` 的 `readState` 新增可选 `sessionModelId`；日志增打四个字段。`src/pages/[adminPath]/ajax/pi/[sessionId]/state.ts` 调用改传 `session.modelId`（D1 权威值，与 prompt.ts 同源）。
- 证据：`git diff --check` 无输出；`readState` 调用方全仓仅 1 处（state.ts），签名可选参数向后兼容；`session.modelId` 已在 `prompt.ts:30` 证明存在。
- 结果：`DEBUG=1` 下每次 2s 轮询都会输出 `selectedModelId` / `appliedModel` / `defaultModelId` / `prefModelApplied`，下轮复现即可对照"选中的"与"实际生效的"是否一致。未跑门禁（用户未触发）。

## 追加：输入框按项目风格加层次（11-19 00:04 用户要求）

- 触发：用户要求「输入内容信息多行框，使用项目的控件，按项目风格，使用其他有层次感觉」。
- 落点：`src/components/admin/pi/PiChatTab.tsx` 引入项目 `Card`；composer 外层由 `bg-background` 改 `bg-muted/20`（与消息区分色），内层由裸 `div rounded-2xl bg-card` 换 `Card`（`rounded-[14px] border bg-card shadow-xs`，与全站卡片一致）；Card 内两段——上段 `flex p-2` 放 Textarea + 发送按钮，下段 `border-t bg-muted/50 rounded-b-[14px]` 工具栏放模型选择 + 提示（仿 `CardFooter` 分层）。
- 兼容：`Card` 默认 `overflow-hidden` 会裁掉 AdminSelect 下拉，故显式 `overflow-visible`（`cn` 用 tailwind-merge，同类 `overflow` 后者胜出）；`[--card-spacing:0px] gap-0 py-0` 消掉 Card 默认 20px 内距，避免输入区虚胖。Textarea 的无蓝框 class 与 `forwardRef` 自动增高行为不变。
- 证据：`git diff --check` 无输出；`src/lib/utils.ts` 实证 `cn` 走 `twMerge`；改动仅 1 文件、JSX 结构配平（已复读 740–792 行）。未跑门禁（用户未触发）。
