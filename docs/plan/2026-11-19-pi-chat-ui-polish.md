# 功能：Pi 对话页 UI 优化（思考展开/折叠 / 输入框铺满 / 头像气泡铺满左右）

- **状态**：✅已完成（实现完成，`tsc --noEmit` 0 错误；完整门禁与浏览器实测由用户手动触发）
- **日期**：2026-11-19
- **触发**：用户「优化功能UI」五项，二次澄清后修正两项方向：①思考标签回复时展开、思考结束折叠（**原先轮询兜底拿不到 partial，实际看不到展开**）；②输入框拉伸填满包裹 DIV、消息**贴靠左右两边**（**原先收窄到 max-w-2xl 反而更靠中间，方向错了**）；③删除「应用当前默认模型」按钮及相关功能；④表头收紧；⑤AI 有头像、用户只有气泡无头像，参照 talorys 头像与输入框布局。
- **关联**：`docs/plan/2026-11-18-pi-layout-talorys-phase2.md`（talorys 布局二期）、`docs/plan/2026-11-19-pi-chat-streaming-thinking.md`（ADR-0083 流式）。

## 决策与落点

| 项 | 实现 | 文件 |
|---|---|---|
| ① 思考展开/折叠 | 「查看思考过程」块：生成期间**保持展开**（标签显示「思考中…」），**整段回复结束才折叠**（不再正文一落字就折，避免一闪而过）。**关键补漏**：原先 `readState` 只回 `live.runFailure`、不含 partial，非 SSE 时前端拿不到思考内容、只剩三点。现 `PiAgentState` 增 `partial`（busy 时 `extractPartialParts(pi.live.generation.message)`），前端 `liveView = SSE ?? state.partial` 统一渲染——轮询兜底也能展开思考 | `Pi.ts` / `PiAssistant.ts` / `PiChatTab.tsx` |
| ② 输入框 + 消息铺满 | **反向改宽**：消息区与 composer 去掉 `mx-auto max-w-2xl` 居中约束 → `w-full` 铺满主列（assistant 头像贴左、用户气泡贴右）；composer 卡片只装 textarea+发送键、textarea `flex-1` 撑满，模型选择/提示行在卡片外下方（talorys 形态） | `PiChatTab.tsx` |
| ③ 删除「应用当前默认模型」 | 删表头按钮、`applyModel` 回调、`pi.ui.applyModel`/`pi.ui.modelApplied` 双语键；model 端点去掉「空 body = 重置默认模型」分支，仅留 `{auto}`/`{provider,id}`，其余 400 | `PiChatTab.tsx` / `zh-CN.ts` / `en.ts` / `model.ts` |
| ④ 表头收紧 | 左右两栏表头 `h-12` → `h-11` | `PiChatTab.tsx` |
| ⑤ 头像与气泡 | **双方都有头像、各贴一边**：assistant = 左侧机器人头像（圆底 `Bot`）+ 正文直排（无 `bg-muted` 气泡底）；用户 = 右侧气泡（`justify-end`）+ **右侧用户头像（圆底 `User`）**；铺满后 AI 贴左、用户贴右，左右对称 | `PiChatTab.tsx` |

## 影响面

- 改：`src/components/admin/pi/PiChatTab.tsx`、`src/shared/Pi.ts`（`PiAgentState.partial`）、`src/server/pi/PiAssistant.ts`（`readState` 带 partial）、`src/pages/[adminPath]/ajax/pi/[sessionId]/model.ts`、`src/shared/i18n/zh-CN.ts`、`src/shared/i18n/en.ts`。
- 不动：D1 / 权限码 / 迁移 / SSE 端点 / 打字机逻辑 / 模型下拉读取（`ajax/pi/models`）。

## 验证记录

- `npx tsc --noEmit`：EXIT=0（share 类型新增 `partial` 后全项目无类型错误）。
- 静态自检：`applyModel`/`modelApplied` 全仓 0、`Card` 0、助手气泡底 `rounded-tl-md bg-muted` 0、`stream!` 0 残留；`max-w-2xl` 仅欢迎页保留（预期）。
- 完整门禁（i18n:check / test / build）与浏览器实测：**未跑**，按项目约定由用户手动触发。

## 完成记录

- ✅ 五项已实现；二次澄清后修正两处方向（思考在轮询兜底也能展开、宽度由收窄改回铺满）。
- 证据（`git diff HEAD`，基点 `2ece5ac`）：
  - `git diff HEAD --stat`：`PiChatTab.tsx`、`Pi.ts`、`PiAssistant.ts`、`model.ts`、`zh-CN.ts`、`en.ts` 均有改动（stat 含更早未提交改动，本轮为其中 hunk）。
  - `npx tsc --noEmit` = EXIT 0；残留 grep 全 0；`git diff HEAD --check` clean。
- code-review 两轴复核后修复：`model.ts` 去 `hasSelection` 重复判据；composer 去重复 `md:text-[15px]`；assistant 条件收紧 `entry.thinking.trim()`。
- 第二轮 code-review（用户「按建议修复」，勾选闪现三点 + 两个判断项）追加修复：
  - **done 后闪「正在思考」三点**：`thinking` 判定加 `!streamDoneRef.current` 门闩——done 时 transcript 未落盘、末尾仍 user，屏蔽等待点；新一轮 startStream / 切会话复位门闩。
  - **Middle Man `messageParts`**：删该私有单行委托，`readEntries` 直接调 `extractPartialParts`；同步 `piStream.ts` 注释；删 `pi-assistant.test.ts` 两个重复反射测试（行为已由 `pi-stream.test.ts` 覆盖）。
  - **Primitive Obsession `modelOptionKey`/`parseModelKey`**：改 `ModelSelectOption`（`AdminSelectOption & {provider, modelId}`），value 仅作 AdminSelect 唯一键、provider/id 随 option 携带，`pickModel` 直接读字段，无字符串反解。
  - 证据：`tsc --noEmit` EXIT=0；`messageParts`/`parseModelKey`/`modelOptionKey` 残留全 0；`pi-stream.test.ts` 10/10、`pi-assistant.test.ts` 6/6（原 8，删 2 重复反射用例）；`git diff HEAD --check` clean。
- 未做：完整门禁与浏览器实测（用户手动触发）。
