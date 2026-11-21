# Markdown 渲染样式第二期：后台 `@uiw` 预览颜色对齐后台主题令牌（`--wmde-*` 重映射，零依赖）

- **状态**：✅ 已完成（代码已实施 + 浏览器视觉验收通过；见文末「完成记录」）
- **日期**：2026-11-21
- **类型**：优化（后台预览视觉一致化，非新功能）
- **关联**：第一期 plan `2026-11-21-markdown-render-style-unify-prose.md`（前台阅读页手写补齐，已实施 + 提交 `c9ff5ac`）、ADR-0087（渲染器维持 2 个 + 前台手写补齐 + 否决插件路线）、后台 `@uiw/react-markdown-preview@5.2.1`
- **用户拍板**：①A 只对齐颜色（不深度对齐排版）+ ②连编辑器预览一起覆盖

## 背景与目标

第一期给前台阅读页 `.mf-rich-content` 手写补齐了 `table`/`blockquote`/任务列表/嵌套列表/`hr` 样式，颜色走 `--mf-*`。第一期采用手写补齐（否决 typography 插件）的已知代价：**站点与后台 `@uiw` 是两套各自维护的样式，无法靠同一插件变量自动对齐**。第二期单独对齐后台这一侧。

目标：让后台 `@uiw` 预览的颜色**跟随后台 Tailwind 主题令牌**（明/暗自动跟随 `.dark`），不再是一套固定的 GitHub 蓝灰配色，与后台其余 UI 视觉统一。

## 调查结论（2026-11-21 只读核实）

### 后台 `@uiw` 预览自带完整样式，不缺元素、不缺明暗跟随

- `@uiw/react-markdown-preview@5.2.1` 自带 `markdown.css`（1084 行），`table`/`blockquote`/`hr`/任务列表**全有样式**——后台不缺元素规则，缺的只是颜色基调。
- 颜色走 `--wmde-*` / `--color-*` CSS 变量（GitHub Primer 配色）：`--color-fg-default`（正文）、`--color-fg-muted`（弱化）、`--color-accent-fg`（链接）、`--color-border-default`（边框）、`--color-canvas-subtle`（代码/斑马纹底）、`--color-canvas-default`（画布）等，**全是 GitHub 硬编码色**（白天 `#24292f` 系 / 暗色 `#0d1117` 系），靠 `data-color-mode` 属性切明暗。
- `AdminMarkdownPreview` 与 `AdminMarkdownEditor` 都已传 `wrapperElement={{"data-color-mode": colorMode}}`（分别 `index.tsx:66` / `index.tsx:270`），所以 `@uiw` 的明暗**已经在跟随后台 colorMode**——只是跟的是 GitHub 那套固定色，不是后台主题色。

### 后台有完整主题令牌 + `.dark` 暗色机制

- `src/styles/admin.css` 有 `:root`（319 行）与 `.dark`（359 行）两套令牌：`--foreground` / `--muted-foreground` / `--border` / `--muted` / `--background` / `--primary` 等。
- 暗色 variant：`@custom-variant dark (&:is(.dark *))`（`admin.css:9`），后台靠 `.dark` 类切换。

### 结论：缺的是「`@uiw` GitHub 色 → 后台主题色」这一层映射

两套变量都在，缺的只是一条把 `@uiw` 的 `--color-*` 指向后台令牌的覆盖。这是第二期最轻的对齐落点。

## 方案：`.wmde-markdown` 变量重映射（零依赖，纯 CSS）

在 `src/styles/admin.css` 新增一条规则，把 `@uiw` 关键颜色变量重映射到后台令牌：

```css
/* 后台 @uiw 预览颜色对齐主题令牌（第二期）：把 @uiw markdown.css 的 GitHub
   硬编码色改指向后台 Tailwind 令牌，让预览跟随后台明/暗主题（.dark 自动跟随，
   无需额外处理），不再是固定 GitHub 蓝灰。只对齐颜色基调，排版结构保持 @uiw
   原生。按 .wmde-markdown 类命中，AdminMarkdownPreview + AdminMarkdownEditor
   两个预览天然一起覆盖。 */
.wmde-markdown {
  --color-fg-default: var(--foreground);      /* 正文 */
  --color-fg-muted: var(--muted-foreground);  /* 弱化文字 */
  --color-accent-fg: var(--primary);          /* 链接/强调 */
  --color-border-default: var(--border);      /* 表格/引用/hr 边框 */
  --color-canvas-subtle: var(--muted);        /* 行内 code / 斑马纹底 */
  --color-canvas-default: var(--background);  /* 画布 */
}
```

- **零新增依赖**：不装插件、不碰 `markdown.css` 本体、不碰 `@uiw` 上游。
- **纯 CSS**：`.dark` 切换时后台令牌变，`@uiw` 跟着变，明暗自动跟随，无需 JS 改动。
- **范围**：按 `.wmde-markdown` 类命中，`AdminMarkdownPreview`（只读卡片，4 模块 + Pi 对话用）+ `AdminMarkdownEditor`（编辑态预览）**两个预览一起覆盖**（用户拍板 ②）。
- **只对齐颜色**（用户拍板 ①A）：排版结构（间距/表格边框/引用块左边框等）保持 `@uiw` 原生 GitHub 风，**不**在后台重复维护一份「类前台」规则。

### 否决的深度对齐路径（①B）

在 `admin.css` 给 `.wmde-markdown` 叠前台那套排版（表格斑马纹、引用块左边框、任务列表样式…）。**否决**：前台是 `--mf-*`、后台是 `--*-foreground` 两套令牌无法共用，要在后台重复维护一份「类前台」规则 → 两处维护、违背 SSOT、长期漂移。若将来真要统一排版，更干净的做法是回头评估前台也上 typography 插件（另一个 ADR 级决策），不在本第二期。

## 影响面

- `src/styles/admin.css`：新增 1 条 `.wmde-markdown { --color-* → 后台令牌 }` 规则（约 10 行含注释）。
- **零改动**：`package.json`（不装插件）、`@uiw` 上游、`markdown.css`、两个预览组件的 TSX（`AdminMarkdownPreview` / `AdminMarkdownEditor` 的 `data-color-mode` 传参保持不变）、前台 `front-site.css`、API / D1 / 权限码。
- 被覆盖的预览：`AdminMarkdownPreview`（fang-yao / ming-ci / zhong-yao / book-chapter 只读卡片 + Pi 对话 bare）+ `AdminMarkdownEditor` 编辑态预览。

## 上游隔离

- 新逻辑 = `admin.css` 新增 1 条 CSS 规则；不碰上游、不碰 `@uiw`、不碰前台。
- 本期是纯视觉调参，**不涉架构取舍，不新写 ADR**（ADR-0087 已覆盖「渲染器维持 2 个 + 否决插件」的架构决策；本期的变量重映射是那个决策下的实施细节）。

## 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行为凑证据运行 `yarn test` / `typecheck` / `check` / 构建 / dev server。
- 自验用只读手段：
  - [ ] 实施后 `git diff --check` 无输出。
  - [ ] 浏览器验证（需用户 `dev-local.bat startbg` 起 dev）：后台打开一个含**表格 / 代码块 / 引用块 / 行内代码**的 Markdown 预览（如 book-chapter 或 fang-yao 只读卡片），确认预览颜色已融入后台主题（正文/边框/底色随主题），不再是 GitHub 蓝灰。
  - [ ] 后台明 / 暗两态各切一遍，确认预览颜色跟随 `.dark` 切换、无硬编码色突兀。
  - [ ] `AdminMarkdownEditor` 编辑态预览与 `AdminMarkdownPreview` 只读卡片两处观感一致（都吃同一条 `.wmde-markdown` 重映射）。
  - [ ] 前台阅读页不受影响（本期只动 `admin.css`，前台 `front-site.css` 未改）。

## 实施更正（2026-11-21 实现时）：选择器需抬特异度

原方案用裸 `.wmde-markdown { … }`（特异度 0,1,0）。实现时核实 `@uiw` 的 markdown.css 变量定义挂在 `[data-color-mode*='dark'] .wmde-markdown` / `[...'light'] .wmde-markdown`（**特异度 0,2,0**），裸类会被压过。故落地改为**明暗各一条、带 `html` 前缀抬到同为 0,2,0**：`html:not(.dark) .wmde-markdown` + `.dark .wmde-markdown`。admin.css 是 `<link>` 入口样式（`AdminShell.astro:166`）、源顺序在组件级 markdown.css（经 `preview.js:10` 引入）之后，同为 0,2,0 时后者胜出，**无需 `!important`**。后台 `<html>` 由 `applyAdminTheme`（`admin-theme.ts:23`）切 `.dark` 类 + `data-color-mode`，两条规则全覆盖。

## 实施二次更正（2026-11-21 浏览器验收时）：上条更正的特异度判断仍错，改用 `!important`

上一条更正把 markdown.css 变量定义当成 (0,2,0)、断言「无需 `!important`」——**这个判断是错的**，导致暗色态失效。浏览器实测（1440 视口，后台笔记预览）：浅色态颜色融入主题正确，**暗色态仍显示 GitHub 硬编码色**（fg-default `#c9d1d9` / accent-fg `#58a6ff` / canvas-default `#0d1117`，非后台暗色令牌 `#f5f7fa`/`#19b7fa`/`#20202d`）。

真实原因：markdown.css 的变量定义是**多选择器组，最强达 (0,3,0)**，含组合形式 `.wmde-markdown[data-color-mode*='dark']`、`[data-color-mode*='dark'] .wmde-markdown-var`（属性 0,1,0 + 类 0,1,0 + 类 0,1,0）。我那条 `.dark .wmde-markdown` 只有 (0,2,0) → 被压；`html:not(.dark) .wmde-markdown` 是 (0,2,1) → 碰巧压过浅色组里某个 (0,2,0) 变体，所以**只有浅色碰巧生效、明暗不一致**。

修法：靠特异性博弈要逐个匹配它的组合形式、脆弱易漏，故改**对这 6 个变量加限定作用域的 `!important`**（仍用 `html:not(.dark)` / `.dark` 两条选择器圈定后台作用域）。依据：markdown.css 的 `--color-*` 是普通声明（已核实无 `!important`），此处 `!important` 必胜，且不外溢到其它属性。这是覆盖第三方库主题变量、必须全场景确定性胜出的正当场景。

二次更正后浏览器复验（1440 视口，后台笔记「冬天的天气与出行准备指南」预览，`AdminMarkdownEditor` 编辑态预览）：

| 变量 | 浅色态（预览=令牌） | 暗色态（预览=令牌） |
|---|---|---|
| fg-default | `#2c2b3d`=`#2c2b3d` ✓ | `#f5f7fa`=`#f5f7fa` ✓ |
| fg-muted | `#667085`=`#667085` ✓ | `#a7adba`=`#a7adba` ✓ |
| border-default | `#dde2ea`=`#dde2ea` ✓ | `rgb(255 255 255/12%)`=同 ✓ |
| accent-fg | `#2c2b3d`=`#2c2b3d` ✓ | `#19b7fa`=`#19b7fa` ✓ |
| canvas-default | `#ffffff`=`#ffffff` ✓ | `#20202d`=`#20202d` ✓ |
| canvas-subtle | `#f1f4f7`=`#f1f4f7` ✓ | `#343445`=`#343445` ✓ |

明暗两态各 6/6 变量 MATCH 后台令牌。

## 完成记录（第二期，2026-11-21；浏览器视觉验收已过）

- 实际改动文件：`src/styles/admin.css`（尾部追加 `.wmde-markdown` 变量重映射块，明暗各一条 + 6 变量 `!important`）。
- 证据：
  - `git diff --stat src/styles/admin.css`、`git diff --check` 无输出（尾随空白干净）。
  - 变量名核对：覆盖的 6 个 `--color-*` 在 `markdown.css` 中都有实际 `var()` 引用（fg-default 7 / fg-muted 4 / accent-fg 2 / border-default 7 / canvas-subtle 5 / canvas-default 6 处），覆盖会生效。
  - 映射目标令牌核对：`--foreground`/`--muted-foreground`/`--primary`/`--border`/`--muted`/`--background` 在 `admin.css` 的 `:root` + `.dark` 各有定义（各 2 处），明暗都能跟随。
  - **浏览器实测（上表）**：明暗两态各 6/6 变量 MATCH 后台令牌，不再是 GitHub 硬编码色。
  - 纯 CSS：未碰任何后台预览组件 TSX、未碰 `markdown.css`、未装依赖（`package.json` 零改动）。
- 结果：后台 `@uiw` 预览的 GitHub 硬编码色改指向后台 Tailwind 令牌，明/暗两态都跟随后台主题（`.dark` 切换自动跟随），不再是固定 GitHub 蓝灰。
- 前台不受影响：本期只动 `admin.css`（仅后台 `<link>` 入口），前台 `front-site.css` 未改、无 `@uiw`。
- 遗留：无（浏览器视觉验收已过，本行与 featureList 回写 ✅）。