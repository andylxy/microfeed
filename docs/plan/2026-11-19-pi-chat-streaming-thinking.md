# 功能立项规划：Pi 对话走流式 + 思考生成中展开、结果落地折叠

- **状态**：规划中
- **日期**：2026-11-19
- **前置**：ADR-0081（Workers AI 双 transport）、ADR-0082（第三方密钥加密存 D1）已落地。本方案不改模型、不改 transport，纯体验优化。

## 背景：慢的根因与本方案定位

上一轮诊断确认：Workers AI `glm-4.7-flash` 回复慢 = reasoning 模型特性（思考 token 占大头）+ 共享池波动，实测 3s~39s。用户选择「② 走流式（不改模型）」，并把体验目标定为：

> 如果有思考内容，在思考流式回复时**展开**；思考结果（正文）落地时，思考才**折叠**。

## 调查取证（已全部确认，附证据）

| 环节 | 现状 | 证据 |
| --- | --- | --- |
| 上游 Workers AI | 原生支持 SSE，`/ai/run/<model>?stream=true` 逐 token 推 `delta.reasoning_content`（思考，先出）+ `delta.content`（正文，后出） | curl 实测（前一轮） |
| SDK transport | `agents@0.33.0` 的 `streamCompletions` 对 Workers AI 模型已发 `stream:true` + `stream_options:{include_usage:true}`，用 `CompletionAssembler` 逐 chunk 组装 | `agents/dist/models/pi-ai/index.js` |
| pi-durable partial | 生成中每 **~100ms** 把 in-flight 响应 commit 到 `pi.live.generation.message`（`AssistantMessage`，含 text + thinking blocks），由 `PartialChanges` 按 `text_delta`/`thinking_delta` 增量追加 | `pi-durable/dist/harness/agent.js` L17 `partialIntervalMs:100`；`harness/live.d.ts` `LiveState.generation.message`；`harness/partial-changes.d.ts` |
| 订阅原语 | `session.watch()` 返回 `WatchHandle<ConversationView>`（`@earendil-works/chord/watch`），`ConversationView={entries,docs}`，支持 `subscribe(listener)` + 异步迭代每次 revision | `pi-durable/dist/harness/types.d.ts` L824-826；`harness/view.d.ts` |
| 后端 readState | 已 `session.watch()` 单读 `pi.live`，但**只取了 `runFailure`，把 `generation.message`（partial）丢弃** | `PiAssistant.ts` L278-280 |
| 前端 | `PiChatTab.tsx` 每 `POLL_INTERVAL_MS=2000` 轮询 `ajaxPiState`（非 SSE）；`ThinkingBlock` `useState(false)` 默认折叠、手动开合 | `PiChatTab.tsx` L55/L88-89 |
| 运行时探针 | 生成中（t=446ms busy=true）transcript 无 assistant 行、thinking=0；t=8922ms 一次性出现 thinking=203/text=522 | `.agent-tmp/pi-stream-probe.mjs` 输出 |

**结论**：上游、transport、pi-durable 三层**已经全流式**，partial 以 ~100ms 粒度躺在 `pi.live.generation.message` 里。瓶颈只有两个：① 后端 `readState` 没把 partial 透出；② 前端 2s 轮询粒度太粗、`ThinkingBlock` 语义相反。**无需改 transport、无需改模型、无需碰上游。**

## 落点

- **层级**：`src/server/pi`（DO 内 SSE 订阅 + 端点）+ `src/pages/admin/ajax/pi`（Worker 桥接）+ `src/components/admin/pi`（前端订阅 + ThinkingBlock）+ `src/shared/Pi.ts`（类型）。
- **分层约束**：DO 订阅 watch 在 server 层；SSE 桥接走既有 `ajax/pi/*` 路由形态；前端只消费 SSE、不 import server。符合 AGENTS.md §3 三条铁律。
- **是否新增模块**：否。扩展现有 Pi 对话链路。

## 方案设计（推荐：SSE 订阅）

### 1. 后端：DO 内新增流式读 + SSE 端点

- `PiAssistant` 新增 `streamState(ownerUserId)`：`session.watch()` 拿 `WatchHandle`，订阅每次 revision，从 `docs["pi.live"].generation.message` 提取 partial（text + thinking 增量），连同 `busy`/`entries` 变化推给调用方。
- 新增 SSE 端点（形态对齐既有 `ajax/pi/[id]/state`）：`GET /admin/ajax/pi/[id]/stream`，`Content-Type: text/event-stream`，事件载荷 `{busy, thinking, text, runFailure}`（partial 增量）。run 结束（`busy=false` 且 partial 转正为 assistant entry）时发终止事件并关流。
- Worker 层 `src/pages/admin/ajax/pi/[id]/stream.ts`：桥接 DO 的订阅流到 Response 流（`ReadableStream`）。

### 2. shared：类型

- `src/shared/Pi.ts` 新增 `PiStreamEvent`（partial 增量 + 终止标记），不把库内 `AssistantMessage` 形状固定进 shared。

### 3. 前端：SSE 订阅 + ThinkingBlock 语义反转

- `PiChatTab.tsx`：提交/继续后改用 `EventSource(ajaxPiStream(id))` 订阅，收 partial 增量实时渲染；保留轮询作降级/兜底（SSE 失败回落 2s 轮询）。
- `ThinkingBlock`：新增 `streaming` 态——生成中（有 thinking 增量、正文未落地）自动**展开**；正文落地（assistant entry 转正）后自动**折叠**，仍可手动开合。现有手动开合行为保留。

## 影响面

- 改动文件（预估 5~7 个）：
  - `src/server/pi/PiAssistant.ts`（新增 streamState）
  - `src/server/pi/handlers.ts`（新增 SSE 处理，若端点在 DO 侧）
  - `src/pages/admin/ajax/pi/[id]/stream.ts`（新增，Worker 桥接；路径按既有 ajax 路由惯例定）
  - `src/components/admin/pi/PiChatTab.tsx`（SSE 订阅 + ThinkingBlock 语义）
  - `src/shared/Pi.ts`（`PiStreamEvent` 类型 + `ADMIN_URLS.ajaxPiStream`）
  - `src/shared/StringUtils.ts`（`ajaxPiStream` URL）
- 被牵连调用方：`readState`/`ajaxPiState` 保留不动（降级兜底）；无破坏性改动。
- 权限：SSE 端点复用 `ajax/pi/*` 既有 owner 鉴权，不加新权限码（非新增页面）。
- API 规范真源 `AGENTS.md` §3：SSE 端点是否需登记 `OpenApiDocument.ts`/`ApiSchemas.ts` 待实现时核对（ajax 内部端点历来自成一体，先按既有 ajax 惯例）。

## 上游隔离

- 新逻辑放 `PiAssistant` 新方法 + 新端点文件；`agents`/`pi-durable` 上游文件零改动。
- 架构决策：**需写 ADR-0083**（Pi 对话流式：SSE 订阅 `pi.live` partial 取代粗粒度轮询）。动代码前先落 ADR。

## 验证

- 测试只写不跑；门禁由用户手动触发 `.microfeed-gate-subset`。
- 纯函数可抽：partial 提取（`pi.live.generation.message` → `{thinking,text}`）抽纯函数直测，不 mock DO。
- 自验用只读探针：复用 `.agent-tmp/pi-stream-probe.mjs` 思路，验证 SSE 端点在生成中持续推 thinking 增量、正文落地后发终止事件。
- [ ] 写出对应测试（partial 提取纯函数；不运行）
- [ ] 只读探针数字已记录（SSE 事件时间线）

## 完成记录（做完后补，必须绑真实证据）

- 实际改动文件：（待实现后填，贴 `git diff --stat`）
- 证据：（待填，至少其一：diff / 门禁真实输出 / commit hash）
- 结果：（待填）
- 遗留：（待填）

> ⚠️ 状态标 ✅ 前「证据」必须有真实内容。虚假报备会被 `/process-log-audit` 打回。
