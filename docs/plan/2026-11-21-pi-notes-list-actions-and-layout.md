# Pi 笔记页三项优化：标签设置报错 / 列表重命名删除 / 详情页铺满

- **日期**：2026-11-21
- **类型**：修改（含 1 个缺陷修复）
- **状态**：✅ 已完成（含同日追加的第二、三轮）
- **关联**：ADR-0086（笔记标签）、`docs/plan/2026-11-21-pi-notes-tags-markdown-editor.md`

## 背景（用户原话）

1. 网站 → 设置 → 标签，提示「网络错误。请刷新页面后重试。」
2. 笔记标题显示是 `Untitled`，需要增加修改标题名称和删除笔记（像对话列表那样有重命名和删除）。
3. 笔记详情页控件只占居中一部分，要求填充满整个详情页。

## 根因

| # | 根因 | 证据 |
| --- | --- | --- |
| 1 | `PiNoteTagsSettingsApp` 用 `crypto.randomUUID()` 生成标签 id。该 API **只在安全上下文**存在；用户实际用的是局域网地址 `http://192.168.2.158:4321`，Playwright 实测该源 `isSecureContext=false`、`crypto.randomUUID` 为 `undefined` → 点「添加标签」抛 TypeError，被 `catch` 统一报成「网络错误」。GET 本身是通的（同源已登录实测 200 `{"entries":[]}`） | 浏览器实测对象：`{isSecureContext: false, randomUUID: "undefined", getRandomValues: "function"}` |
| 1b | 顺带发现：设置页删除标签的确认按钮传 `t("common.delete")`，两份语言文件都**没有**该键，弹窗按钮显示原始键名 `common.delete` | Playwright 快照 `button "common.delete"` |
| 2 | `PiNotesTab` 列表行只渲染一个选择按钮，`setRowDeleteNote` 只由编辑器的垃圾桶触发，列表里没有任何重命名/删除入口 | 代码：旧 `li` 只有一个 `<Button>` |
| 3 | 编辑器内容列写死 `mx-auto w-full max-w-[44rem]`（704px 居中），宽屏两侧留白；容器 `min-h-[32rem]` 也没有桌面端满高约束 | 代码：`PiNoteEditor.tsx` 内容容器；对比 `PiChatTab` 用 `lg:h-[calc(100svh-7.5rem)]` |

## 落点与改动

| 文件 | 改动 |
| --- | --- |
| `src/shared/Pi.ts` | 新增 `newPiNoteTagId()`：用 `crypto.getRandomValues` 拼 v4 UUID（36 字符 < schema 64 上限），不依赖安全上下文 |
| `src/components/admin/settings/PiNoteTagsSettingsApp/index.tsx` | `crypto.randomUUID()` → `newPiNoteTagId()` |
| `src/components/admin/pi/PiNotesTab.tsx` | ①每行加 `MoreHorizontal` 下拉（重命名 / 删除），移动端常显、桌面端 hover/focus 出现；②重命名走 `AdminDialog` + `PUT {title}`（无 `mode:"overwrite"`，走 `updateNote` 部分更新，不覆盖正文）；③删除复用 `PiDeleteDialog`；④新建笔记标题用当前语言 `t("pi.notes.untitled")`（「未命名」/「Untitled」），列表空标题回落同键；⑤容器补 `lg:h-[calc(100svh-7.5rem)]` |
| `src/components/admin/pi/PiNoteEditor.tsx` | 内容列去掉 `mx-auto max-w-[44rem]`，改为 `w-full px-5 py-8 md:px-8 md:py-10`；新增「列表重命名回灌标题」effect：`note.title` 变化且本地标题未被手工改过时同步 `title`/`saved.title`（不重挂组件，避免丢失未保存内容） |
| `src/shared/i18n/{zh-CN,en}.ts` | `common.delete`、`pi.notes.rename` / `renameTitle` / `moreActions` 双语补齐 |

## 完成记录（证据）

- `./node_modules/.bin/tsc --noEmit` → 退出码 **0**（无输出）。
- `scripts/check-i18n.ts` → `referenced keys 2643`、`en / zh-CN 3257 / 3257`、`i18n check passed`。
- `git diff --check` → 无输出（无空白错误）。
- Playwright 实测（同一 dev server，两个源）：
  - **局域网源** `http://192.168.2.158:4321`（复现源）：`isSecureContext=false`、`crypto.randomUUID` 为 `undefined`；改后设置页「添加标签」成功，列表出现「临时标签」，删除确认按钮已显示「删除」而非 `common.delete`；测试标签已删除，字典回到空。
  - **127.0.0.1**：新建笔记 → 列表与编辑器均显示「未命名」（不再出现英文 `Untitled`）；行内 `⋯ → 重命名` 改为「临时测试笔记」后列表与打开中的编辑器标题同步、状态仍为「已保存」；行内 `⋯ → 删除` 弹确认框、确认后该行消失、其余 5 篇笔记不变（测试笔记已清理）。
  - 布局：1600×900 下详情页内容横向铺满右栏、纵向填到页面底部；420×800 下行内 `⋯` 常显且不遮挡摘要。

## 第二轮（同日追加）：就地改名 / 阅读宽度 / 标签平铺多选

用户追加三项（原「已知未做」前两项 + 标签交互改造）：①列表双击就地改名与弹窗改名**两项都保留**；②超宽屏正文行宽偏长，加「阅读宽度」开关；③详情页标签从下拉改成平铺多选色块，参考记忆页「新增记忆-分类」。

### 落点与改动

| 文件 | 改动 |
| --- | --- |
| `src/components/admin/pi/PiNotesTab.tsx` | ①行 `<Button>` 加 `onDoubleClick={startInlineRename(note)}`；`inlineRenameId === note.id` 时该行渲染就地 `<Input>`（Enter 提交 / Escape 取消 / blur 提交，Escape 用 `inlineCancelRef` 抢在 blur 前置位避免误提交）；②弹窗改名与就地改名共用 `commitRename(note, value)`（修掉原先 `commitRename()` 无参调用）与 `cancelRename`；③新增 `startInlineRename`，`cancelRename` 同时清 `renaming` 与 `inlineRenameId` |
| `src/components/admin/pi/PiNoteEditor.tsx` | ①新增 `READING_WIDTH_KEY` + `readReadingWidthPref`/`writeReadingWidthPref`（只存 localStorage，键 `pi.notes.readingWidth`，`narrow`/`full`）；②`narrowReading` state + 持久化 effect；③工具条加阅读宽度开关（`aria-pressed`，图标 `Maximize2`/`Minimize2`）；④内容列 `readingWidthClass = narrowReading ? "mx-auto max-w-[72rem]" : "w-full"`；⑤标签区改平铺多选：字典非空时逐个渲染，已选用 `PiTagBadge`（带 × 移除），未选用虚线 `Badge` 包在 `<button>` 里（`aria-label` 带 `{{name}}`），达上限禁用未选项并显示 `tagLimitReached` |
| `src/shared/i18n/{zh-CN,en}.ts` | 新增 `pi.notes.addTagToNote`（`{{name}}`）、`pi.notes.readingWidth`；删除已无引用的 `pi.notes.addTag`（原下拉用，平铺后弃用） |

### 完成记录（证据）

- `./node_modules/.bin/tsc --noEmit` → 退出码 **0**。
- `scripts/check-i18n.ts` → `referenced keys 2644`、`en / zh-CN 3258 / 3258`、`i18n check passed`。
- `git diff --check` → 无输出。
- Playwright 实测（`http://127.0.0.1:4321/admin/pi/notes`，1600×900）：
  - **双击就地改名**：双击首行 → 行内出现聚焦 `textbox "重命名笔记"`；改「就地改名测试」回车 → 行标题变「就地改名测试 · 刚刚」，打开中的编辑器标题同步为同值。
  - **弹窗改名**：`⋯ → 重命名` → `dialog "重命名笔记"` 弹出、预填当前标题；改「弹窗改名测试」保存 → 行与编辑器均同步、弹窗关闭、状态「已保存」（两条改名路径共存）。
  - **阅读宽度**：默认 `w-full`、`max-width: none`；点开关后 `mx-auto max-w-[72rem]`、`computed max-width: 1152px`；偏好写 localStorage，重挂后开关仍为 `pressed`（持久化生效）；测后已清除该键还原默认。
  - **标签平铺多选**：标签区平铺「习惯」「规则」虚线块，逐个点击 → 各变成带 × 的已选 Badge（`移除标签 习惯`/`移除标签 规则`），两标签同时选中（多选）；`×` 可摘除回未选态。测试标签已全部摘除、标题已改回 `PROBE_REL`，无残留。
  - 浏览器快照临时文件已删除（`.agent-tmp/playwright-output/`）。

## 第三轮（同日追加）：详情页默认「写作」/ 预览态项目·标签只读

用户追加两项：①`/admin/pi/notes/` 详情页打开**默认激活「写作」**，不要自动跳「预览」；②**预览态**下项目与标签也一并改为**只读**，不可再改。

### 落点与改动

| 文件 | 改动 |
| --- | --- |
| `src/components/admin/pi/PiNoteEditor.tsx` | ①`mode` 初值由 `note.content === "" ? "edit" : "preview"` 改为恒 `"edit"`（即便已有正文也不再自动进预览，看预览由用户自己点「预览」分段）；②预览态项目块渲染纯文本 `projectValue?.label`（兜底「无项目」），不再渲染 `AdminSelect`；③预览态标签区只渲染已选标签的只读 `PiTagBadge`（不传 `onRemove`，无 × 摘除），隐藏未选虚线可点块与达上限提示；写作态保持原可交互 `AdminSelect` + 平铺多选色块 |

### 完成记录（证据）

- `./node_modules/.bin/tsc --noEmit` → 退出码 **0**（首次报 `projectValue possibly undefined`，改用可选链 + 兜底后通过）。
- `scripts/check-i18n.ts` → `referenced keys 2643`、`en / zh-CN 3257 / 3257`、`i18n check passed`（本轮零 i18n 键增删）。
- `git diff --check` → 无输出。
- `vitest run tests/unit/pi-i18n-keys.test.ts` → 9/9 passed（`PiNoteEditor` 无专属组件测试，取最相关 pi 键名测试）。
- Playwright 实测（`http://127.0.0.1:4321/admin/pi/notes`，1600×900）：
  - **默认写作**：点开 PROBE_REL → 分段控件 `写作 [pressed]`、`预览` 未激活；项目为可交互 combobox、标签为可点虚线块（写作态原样）。
  - **预览只读**：点「预览」→ 项目从 combobox 变纯文本 `generic "项目"`「无项目」（无「Open 项目」按钮）；贴上「习惯」「规则」两标签后，预览态标签组渲染为 `generic` 只读徽章（无「移除标签 ×」按钮），未选虚线块与上限提示均不出现。
  - 测试标签已全部摘除，PROBE_REL 恢复原状；浏览器快照临时文件已删除（`.agent-tmp/playwright-output/`）。

## 已知未做

- 无。第三轮把「默认写作」「预览态项目/标签只读」都已补齐。
