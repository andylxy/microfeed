# 功能：Pi 对话页三项 UI 修正（顺序 / Markdown / 回复自动出现）

- **状态**：✅已完成（代码落盘、静态校验通过、CDP 真浏览器 4 项断言全部拿到实证据）。
- **日期**：2026-11-18
- **触发**：用户指出 ①对话显示方式和顺序与 talorys 不同 ②Markdown 未渲染 ③回复内容要刷新才看到。
- **关联**：`docs/plan/2026-11-17-pi-ui-redesign.md`（上一轮 9 tab 重构），本文件只记追加修正。

## 根因（实证据）

| # | 现象 | 根因与证据 |
|---|---|---|
| 1 | 顺序与 talorys 不同 | `PiAssistant.readEntries()` 调 `harness.session().entries({}, limit)`；`agents@0.33.0` `dist/harness/pi/index.js` 注释与实现明确「newest first unless `query.order` is `ascending`」。UI 原样渲染 → 最新消息在最上。talorys `ChatPage.tsx` 是时间正序、最新在底。 |
| 2 | Markdown 没渲染 | `PiChatTab` 用 `whitespace-pre-wrap` 直接吐 `entry.text`；项目已有共享只读渲染器 `AdminMarkdownPreview`（`PiNotesTab` 在用），对话页没接。 |
| 3 | 回复要刷新才出现 | 轮询在「空闲」或「任意 fetch 异常 / 409」时直接停表；提交后 DO transcript 落盘晚于 D1 回执，瞬时空闲 / 409 掐断轮询，刷新等于重跑首次加载。另 `displayText` 对揭示表缺失的条目返回空串，也会让回复看起来不存在。PiApp 左栏与 PiChatTab 内部各有一份会话列表（同屏两份）。 |

## 决策与落点

- 顺序：`loadState` 把端点结果 `.reverse()` 成时间正序（不动 server / API，遵守上一轮决策 1「数据接口与业务逻辑不动」）。
- 布局：主区改为 talorys 的「固定头 → 消息滚动区 → 底部 composer」；会话列表只留 PiChatTab 内一份，PiApp 左栏只放 9 个 tab；用户上翻阅读时不抢滚动。
- Markdown：复用 `AdminMarkdownPreview`，新增 `variant="bare"`（无边框卡片）与 `skipHtml`；`skipHtml` 走新增 `remarkNoRawHtml`，因为 `@uiw/react-markdown-preview` 5.x 固定带 `rehype-raw`，props 关不掉，AI 回复里的原始 HTML 不能变成可执行 DOM。
- 轮询：新增纯函数模块 `piPolling.ts`（`shouldStopPolling` / `shouldStopOnTranscriptMissing`）+ 7 条单测。生成中（busy 或 pending>0）绝不停表；空闲且新回复已落盘立即停；空闲但回复未落盘等 45 秒宽限窗；409 在宽限窗内静默续轮询；网络连续失败 3 次才停。提交 / 继续会重启已停的 interval。
- 打字机：`piTypewriter.ts` 按 Unicode 码点计数与截断，避免 emoji 代理对被截半；揭示表缺 id 时显示全文（防御性兜底）。`tests/unit/pi-typewriter.test.ts` 增至 14 条。
- 注释/文案：无新增 i18n 键；复用既有 `pi.ui.*`。

## 影响面

- 改动：`src/components/admin/pi/PiChatTab.tsx`、`PiApp.tsx`、`piTypewriter.ts`、`src/components/admin/shared/AdminMarkdownPreview/index.tsx`、`tests/unit/pi-typewriter.test.ts`。
- 新增：`src/components/admin/pi/piPolling.ts`、`src/components/admin/shared/AdminMarkdownEditor/remarkNoRawHtml.ts`、`tests/unit/pi-polling.test.ts`。
- 不改：server / pages / API / D1 / 权限码 / 迁移 / i18n 既有键。

## 验证记录（2026-11-18 00:13–01:05）

- `yarn typecheck`（`CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD=100000`）：EXIT=0，`Result (1079 files): 0 errors / 0 warnings / 9 hints`。日志 `.agent-tmp/typecheck-chat-fix3.log`。
- `yarn vitest run tests/unit/pi-typewriter.test.ts tests/unit/pi-polling.test.ts`：2 文件 21/21 通过（打字机 14、轮询 7）。
- `yarn i18n:check`：en / zh-CN 3065/3065，passed。
- `git diff --check`：无输出（干净）。
- `code-review` 两轴并行审查：Standards 0 硬违规（5 条判断项，其中重复 className 串 / 未用导入 / `animate-pulse` 重复 / 停表逻辑不可测已修）；Spec 2 条实质问题（生成中会话仍停表、raw HTML 未拦）已修；另 2 条（共享组件新增 API、打字机模块）属本轮必要实现，保留。
- CDP 真浏览器复核（2026-11-18 01:0x，headless Chrome + CDP，本地实例 `ctwh-881019-xyz`，账号 `probe-admin@local.test`）：

  | 断言 | 实测结果 | 判定 |
  |---|---|---|
  | ①会话列表只 1 份 | `asideCount=2`（1 个左侧 tab 导航 + 1 个会话列表）、`sessionListCount=1` | PASS |
  | ②主区顺序 头→消息→composer | `mainChildClasses` = `flex h-12 ...` → `min-h-0 flex-1 overflow-y-auto` → `shrink-0 border-t ...`；`headerFirst=true`、`msgBeforeComposer=true` | PASS |
  | ③Markdown 渲染 | `markdownCount=7`，`.wmde-markdown` 节点存在，`bubbleRoles` 为 `U A A A A U A A A U A A A`（时间正序，最新在底） | PASS |
  | ④回复无需刷新自动出现 | 提交后 800ms 用户气泡出现（`hasProbeText=true`），未刷新页面轮询到回复：`FINAL_TAIL` = `...CDP验证：请只回复 ok 两个字母\n\nok` | PASS |

  - 说明：脚本内的 `REPLY_AUTO_APPEARED` 判定条件（要求 bubbles 数增加且 md≥1）偏严——打字机是往已有 assistant 气泡内增量填充文本，气泡数不增，故该布尔为 false；`FINAL_TAIL` 出现 `ok` 才是回复落地的直接证据，人工判定 ④ PASS。
  - 500 根因已定位：前 5 次误用 `yarn dev:astro`（纯 Astro，不注入 `.dev.vars` secrets，日志报 `Missing required secrets: RESEND_API_KEY`）→ 所有路由 500。正确命令 `yarn manage dev --local --instance ctwh-881019-xyz`（进程链 PID 32596→34276）启动后 HTTP 200，与代码无关。

## 完成记录

- ✅ 全部 4 项断言通过：会话列表 1 份、主区顺序正确（头→消息→composer）、`.wmde-markdown` 渲染 7 处、发消息后不刷新能自动看到回复（tail 含 `ok`）。证据见上表与 `docs/plan/2026-11-18-pi-chat-ui-fix.md` 本文件验证记录；截图 `.agent-tmp/pi-ui-shots/*.png`。
- 静态证据：typecheck 0 errors、单测 21/21、i18n 3065/3065、diff --check 干净（详见上节）。
