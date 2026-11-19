# ADR-0083: Pi 对话走流式——SSE 订阅 `pi.live` partial，思考生成中展开、正文落地折叠

现状：Pi 对话的模型回复体验是「整段黑箱等 2s 轮询」。上游 Workers AI、SDK transport、
pi-durable 三层**早已全流式**，partial 以 ~100ms 粒度躺在 `pi.live.generation.message`，
但项目没接出来：

- `PiAssistant.readState`（`PiAssistant.ts:271-306`）已 `session.watch()` 单读 `pi.live`，
  但只取了 `runFailure`，把 `generation.message`（in-flight partial）**丢弃**。
- 前端 `PiChatTab.tsx:55` 每 `POLL_INTERVAL_MS=2000` 轮询 `ajaxPiState`（非 SSE）。
- `ThinkingBlock`（`PiChatTab.tsx:88-89`）`useState(false)` 默认折叠、手动开合，
  与用户要的「生成中展开、正文落地折叠」语义相反。

根因证据（2026-11-19 只读调查）：

- `pi-durable/dist/harness/agent.js:17` `partialIntervalMs: 100` —— 生成中每 ~100ms 把
  partial commit 进 `pi.live.generation.message`（`LiveState.generation.message`，
  `harness/live.d.ts`），由 `PartialChanges` 按 `text_delta`/`thinking_delta` 增量追加
  （`harness/partial-changes.d.ts`）。
- `session.watch(window, context=BG)`（`agents/dist/harness/pi/index.js:585-586`）返回
  `WatchHandle<ConversationView>`（`chord/dist/watch.d.ts:55`，含 `value`/`start(listener)`/
  `stop()`/`closed`）；`ConversationView = {entries, docs}`（`harness/view.d.ts`）。
- 运行时探针：生成中（t=446ms busy=true）transcript 无 assistant 行、thinking=0；
  t=8922ms 一次性出现 thinking=203/text=522。**partial 只在 `pi.live`，不在 transcript。**

- 状态：Accepted（2026-11-19 拍板，方案 A·SSE 订阅）
- 关联：ADR-0077（Pi 数据载体）、ADR-0081（双 transport，互不冲突）、ADR-0082（密钥存 D1，互不冲突）
- 依据：`src/server/pi/PiAssistant.ts:271-306`、`src/components/admin/pi/PiChatTab.tsx:55,88-89`、
  `src/pages/[adminPath]/ajax/pi/[sessionId]/state.ts`；
  `node_modules/@earendil-works/pi-durable/dist/harness/{agent.js:17,live.d.ts,partial-changes.d.ts,types.d.ts:824-826,view.d.ts}`、
  `node_modules/agents/dist/harness/pi/index.js:585-586`、`node_modules/@earendil-works/chord/dist/watch.d.ts:55`

## 决策

1. **不改模型、不改 transport、不碰上游**。慢的根因是 reasoning 模型特性 + 共享池波动
   （实测 3s~39s），本 ADR 只做体验优化：把已有的 partial 流接出来，不等整段落地。

2. **D1（决策1）后端新增 SSE 流式读端点，订阅 `session.watch()` 的 `pi.live` partial**。
   `PiAssistant` 新增 `streamState(ownerUserId, onEvent)`：`session.watch()` 拿
   `WatchHandle`，`start(listener)` 订阅每次 revision，从 `docs["pi.live"].generation.message`
   提取 partial（复用 `messageParts` 的 content 解析，`{type:"thinking"}`/`{type:"text"}`
   与现有 transcript 解析同形状），连同 `busy`/`runFailure` 经 `onEvent` 回调推出；
   run 结束（`busy=false` 且 partial 已转正为 assistant entry）发终止事件并 `stop()`。
   Worker 层新增 `src/pages/[adminPath]/ajax/pi/[sessionId]/stream.ts`：`GET`，
   `Content-Type: text/event-stream`，用 `ReadableStream` 桥接 DO 回调到响应流。
   - **权限**：复用 `CONTENT_PI_CHAT_READ`（与 `state.ts` 同码），不加新权限码（非新增页面）。

3. **D2 SSE 事件载荷 = 全量快照，非增量 delta**。每个事件发当前累积的
   `{busy, thinking, text, runFailure}`（partial snapshot），前端直接渲染、不做 delta 合并。
   理由：partial 提交间隔 ~100ms、单条回复文本量级 KB 级，全量快照的重复传输成本可忽略，
   换取前端零状态合并逻辑、断线重连天然自愈（最新快照即最新状态）。

4. **D3 前端改 EventSource 订阅，保留 2s 轮询作降级兜底**。提交/继续后开
   `EventSource(ajaxPiStream(id))`，收事件实时渲染；SSE 建立/失败时回落既有
   `loadState` 轮询。轮询链路（`ajaxPiState`/`readState`）**保留不动**，作为兜底与
   transcript 落盘后的最终刷新（SSE 终止事件后调一次 `loadState` 拉全量 entries）。

5. **D4 ThinkingBlock 语义反转：生成中自动展开、正文落地自动折叠**。`ThinkingBlock`
   新增 `streaming` 态——有 thinking 增量且正文未落地时默认展开；assistant 正文转正后
   自动折叠；手动开合始终保留（覆盖自动行为）。

6. **D6 与 ADR-0081 / ADR-0082 互不冲突**。本 ADR 只加「读 partial」的 SSE 端点，
   不碰 Workers AI transport 判据（0081）、不碰第三方 key 存储（0082）。

## 被否选项

- **B 轻量轮询**：`readState` 透出 partial，前端仍 2s 轮询。改动最小，但流式粒度受限于
  2s，思考展开是「每 2s 跳一段」而非逐 token，达不到用户要的「流式展开」观感。已否。
- **改 transcript 落盘时机**（生成中就写 assistant entry）：违反 pi-durable 的 partial/
  transcript 分层设计（partial 属 `pi.live`，transcript 只收 commit 后的完整 entry），
  且会造成 transcript 抖动与打字机重复。已否。
- **WebSocket**：项目 ajax 链路无 WS 先例，SSE 单向推送已满足「服务端→前端」的 partial
  流，无需双向。已否。

## 风险与缓解

| 风险 | 缓解 |
|---|---|
| SSE 长连接占用 DO | run 结束即 `stop()` + 关流；前端断开（`EventSource` 关闭/切会话）时 Worker 取消 `ReadableStream`，回调里检测取消并 `stop()` |
| 生成中 DO 被驱逐 | partial 本就是可丢失的进度（`persistWithinMs` 语义）；驱逐后前端 SSE 断开 → 回落轮询 → DO 重建后 watch 重开 |
| Workers/Miniflare 的 SSE 兼容 | 用标准 `ReadableStream` + `text/event-stream`；本地 dev 与生产均支持 |
| 前端 SSE 不被某些环境支持 | `EventSource` 失败即回落 2s 轮询，功能不降级、只降实时性 |
