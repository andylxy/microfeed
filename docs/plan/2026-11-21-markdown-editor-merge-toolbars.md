# AdminMarkdownEditor 两层工具栏合并为一层

- **日期**：2026-11-21
- **类型**：修改
- **状态**：✅ 已完成（含同日追加的标题控件改造：下拉 → H1–H6 平铺按钮）
- **关联**：ADR-0086（标注标记迁入 Markdown 编辑器）

## 背景（用户原话）

AdminMarkdownEditor 现在有两组快捷按钮——标题/粗体等一组、方剂/中药等另一组，分两层工具栏；要求合在一起，把方剂、中药等全部追加在「自动链接」后边。

## 根因

| 现象 | 证据 |
| --- | --- |
| 标注标记（方剂/中药…）自起一排，渲染成第二个 `role="toolbar"` | `AdminMarkdownEditor/index.tsx` 旧代码：`<EditorFormatToolbar/>` 之后另有 `{markers.length>0 && <div role="toolbar" …>}` |
| 共享动作末位恰是「自动链接」（`autolink`） | `src/client/markdownActions.ts:80` `EDITOR_TOOLBAR_ACTIONS` 最后一项 |

## 落点与改动

| 文件 | 改动 |
| --- | --- |
| `src/components/admin/shared/EditorFormatToolbar.tsx` | 新增可选 `children?: ReactNode`，在 `EDITOR_TOOLBAR_ACTIONS.map(...)` 之后渲染 `{children}`——额外控件与内置按钮同排同款；组件仅 `AdminMarkdownEditor` 一处引用，加可选 prop 不影响他处 |
| `src/components/admin/shared/AdminMarkdownEditor/index.tsx` | 删掉第二个 `role="toolbar"` 的 markers `<div>`；把 markers 按钮作为 `children` 传进 `<EditorFormatToolbar>`（按钮 className 与内置一致），`markers.length>0` 守卫保留 |
| `src/shared/i18n/{zh-CN,en}.ts` | 删除已无引用的 `shared.annotationMarkerToolbar`（合并后单一工具栏无独立标签） |

## 完成记录（证据）

- `tsc --noEmit` → 退出码 **0**。
- `scripts/check-i18n.ts` → `referenced keys 2643`、`en / zh-CN 3257 / 3257`、`i18n check passed`（各较改前 −1，即删掉的 `annotationMarkerToolbar`）。
- `git diff --check` → 无输出。
- 受影响组件测试 `vitest run`（editor-format-toolbar / admin-markdown-editor-preview / -selection / admin-tcm-note-fields / admin-rich-editor-modes）→ **5 文件 30 测试全过**。
- 真机（Playwright，`127.0.0.1:4321/admin/pi/notes/`，打开 PROBE_REL）：
  - `document.querySelectorAll('[role="toolbar"]').length` = **1**（改前 2）。
  - 单工具栏 30 个控件，「自动链接」在第 15 位（index 14），其后紧接 方剂/中药/剂量/出处/按语/强调/蓝字/名词解释/橙字/批注/蓝字/黑字/总起/异文/测试——与诉求「全部追加在自动链接后边」一致。
  - 功能保留：选中文本后点「方剂」→ 正文插入 `$f{测试正文}`（方剂 code=`f`），包装逻辑不变。
  - 测试用临时正文已清空、探针笔记 content/tags 复原为空，浏览器快照临时文件已删。

## 同日追加：标题控件改造（下拉 → H1–H6 平铺按钮）

用户两轮诉求，第二推翻第一：

1. **第一轮（已被推翻）**：标题下拉选完「一级标题」仍显示默认占位「标题」，希望选中后回显所选级别。曾实现为「下拉回显光标所在行级别」——`headingLevelAtLine(value, caret)` 纯函数 + `selectionchange` 跟踪 + rAF 延一帧读 DOM，把级别喂给受控 `<select>`。
2. **第二轮（当前形态）**：用户指出回显状态**重开编辑器就丢**，要维持得加跨会话持久化、太复杂；改为**取消下拉**，把标题做成 **H1–H6 六个平铺按钮，放在「加粗」之前**。级别写在按钮脸上，无需任何状态即可读，点了就给光标所在行套级别，**无状态可丢**——从根上消掉第一轮要解决的回显问题。

### 最终落点与改动

| 文件 | 改动 |
| --- | --- |
| `src/components/admin/shared/EditorFormatToolbar.tsx` | 标题项由单个 `<select>`（H1–H6 收进下拉）改为**展开成 H1–H6 六个平铺按钮**（在后续「加粗」等之前）。可见文本用语言中立的短记法 `H<level>`；`aria-label`/`title` 仍用本地化「N 级标题」。移除第一轮加的 `activeHeadingLevel` prop。`EDITOR_TOOLBAR_ACTIONS.map` 不再需要 `index`（标题按钮 key 用 `opt.level`） |
| `src/components/admin/shared/AdminMarkdownEditor/index.tsx` | 移除第一轮加的整条回显机制：`activeHeadingLevel` state、`headingLevelAtLine` 跟踪、`updateHeadingLevelRef`、`scheduleUpdateHeadingLevel`、`selectionchange` 监听 effect、传给工具栏的 prop。工具栏恢复 `<EditorFormatToolbar onAction={onToolbarAction}>` |
| `src/client/markdownActions.ts` | 第一轮加的 `headingLevelAtLine` 纯函数随下拉一起删除（生产代码已无调用方）——该文件回到合并工具栏前的状态，净零改动 |
| `tests/unit/client/markdown-actions.test.ts` | 删掉 `headingLevelAtLine` 的 import 与单测段 |
| `tests/unit/components/editor-format-toolbar.test.ts` | 控件计数改为 `EDITOR_TOOLBAR_ACTIONS.length - 1 + 6`（标题项 1 个下拉 → 6 个按钮）；断言可见文本 `>H1</button>`/`>H6</button>`，`aria-label` 仍断言 `Heading 1`/`Heading 6` |

`EDITOR_TOOLBAR_ACTIONS`（`src/client/markdownActions.ts`）本身未改：标题仍是列表首项、`options` 仍是 1–6 级，只是渲染端把它摊成六个按钮而非一个下拉。

### 设计取舍

- **平铺按钮 vs 下拉 + 持久化**：下拉要回显就得把「当前级别」存下来（localStorage/settings），为一处视觉细节引入跨会话状态不值；平铺按钮把级别直接写在脸上，**零状态、零持久化**，重开编辑器也不存在「状态丢失」。
- **可见文本 `H1` vs 本地化「一级标题」**：按钮脸部用语言中立的 `H1`–`H6`（短、六枚并排不挤），无障碍名（`aria-label`/`title`）仍用本地化「N 级标题」，屏幕阅读器读到语义而非缩写。

### 完成记录（证据）

- `tsc --noEmit` → 退出码 **0**（首轮报 `index` 未使用，去掉 map 第二参数后通过）。
- `scripts/check-i18n.ts` → `referenced keys 2643`、`en / zh-CN 3257 / 3257`、`i18n check passed`（`richEditor.heading*` 仍被 `aria-label` 用着，零键增删）。
- `git diff --check` → 无输出。
- `vitest run tests/unit/client/markdown-actions.test.ts tests/unit/components/editor-format-toolbar.test.ts` → **2 文件 22 测试全过**（markdown-actions 19 + toolbar 3）。
- 真机（Playwright，`127.0.0.1:4321/admin/pi/notes/`，打开 PROBE_REL）：
  - 工具栏 `selectCount: 0`（下拉已取消）；H1–H6 平铺在索引 0–5，「加粗」在索引 6（**六枚全在加粗之前**），顺序 H1→H6；`aria-label` 为本地化「一级标题」…「六级标题」。
  - 点 `H1` → 正文 `标题回显测试正文` 变 `# 标题回显测试正文`；再点 `H3` → 变 `### 标题回显测试正文`（**级别替换而非叠加**，无 `# ###`）。
  - 测试正文已清空复原（0 词、列表摘要无残留），浏览器快照临时文件已删。
