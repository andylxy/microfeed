# Markdown 渲染样式方案（渲染器维持 2 个，前台阅读页样式手写补齐到 prose 水准）

- **状态**：🔨 进行中（第一期实施中；方案口径 2026-11-21 复核后已更正，见文末「方案更正记录」）
- **日期**：2026-11-21
- **类型**：优化（渲染样式补齐，非新功能）
- **关联**：`src/shared/BodyFormat.ts`（`marked` 渲染链路）、`src/styles/front-site.css`（`.mf-rich-content` 样式，前台唯一来源）、后台 `@uiw/react-markdown-preview` 预览、ADR-0087

> ⚠️ 本文是**方案设计**。第一期正在实施；第二期（后台一致化）单独一期、本期不做。

## 背景（用户原话与诉求）

1. 「项目 Markdown，渲染组件是手搓的，展示效果不是很好。有没有合适的项目的 MD 渲染组件？」
2. 「有三个（渲染组件）。那管理的成本是不是很高。出一个优化功能方案，统一使用一个是否可以。」

诉求两层：①觉得渲染效果差；②担心渲染组件多、管理成本高，想统一成一个。

## 调查结论（这是方案的事实基础，先纠正两个认知）

### 结论一：渲染组件不是「三个并列」，是「一个 + 它的传递依赖」

| 包 | 直接依赖? | 谁在用 | 产出 | 运行环境 |
| --- | --- | --- | --- | --- |
| `marked@18` | ✅ 直接 | `src/shared/BodyFormat.ts`（唯一） | **HTML 字符串** | 服务端 / Worker（纯字符串，无 React） |
| `@uiw/react-markdown-preview@5` | ✅ 直接 | 后台 3 处：`AdminMarkdownEditor` 预览、`AdminMarkdownPreview`、`PiMarkdownWithTasks` | **React 组件**（自带 prose 样式 + prism 高亮） | 浏览器 / React（要 react 运行时） |
| `react-markdown@10` | ❌ **传递** | `src/` **零直接引用** | — | 由 `@uiw` 内部依赖拖入，不单独算 |

证据：`grep '"react-markdown"' package.json` → 非直接依赖；`grep "from 'react-markdown'" src/` → 无；`@uiw/react-markdown-preview/package.json` dependencies 含 `react-markdown ~10.1.0`。

**所以「三个要维护」是误会：真实并列的只有 2 个，且职责不重叠、不可互相替代**（`marked` 出字符串喂 Worker/`set:html`/RSS；`@uiw` 出 React 组件要 react 运行时）。

### 结论二：渲染效果差，根因是**样式**不是解析器

- 阅读页链路：`marked.parse()` → HTML 字符串 → `<div class="mf-reader-body mf-rich-content"><Fragment set:html={...} /></div>` → 靠 `.mf-rich-content` CSS 上样式。
- `.mf-rich-content` 现有规则（`themes/default/src/theme.css:294-306` + `front-site.css` 编译产物）**只覆盖**：容器 `line-height:1.6`、子元素间距、`h1/h2/h3` 字号、`p/ul/ol` 外距、`a/img`、行内 `code`、`pre`。
- **缺口（靠浏览器默认兜底，故显糙）**：`table`（无边框/无斑马纹/无内边距）、`blockquote`（无左边框/无底色）、GFM **任务列表**（`- [ ]` 的 checkbox 无样式）、**嵌套列表**缩进、`hr`。
- `marked` 解析本身够用：`body-format.test.ts` 里表格、任务列表、`<br>` 换行、标题层级均通过。**换渲染器不解决样式问题。**

### 结论三：「统一成一个渲染器」两条路都让某一方变差，不建议

| 路线 | 做法 | 代价 |
| --- | --- | --- |
| 全统一到 `@uiw` | `BodyFormat.ts` 也用 `@uiw` 出 HTML | `@uiw` 是 React 组件，Worker 里出字符串要走 `renderToStaticMarkup`，把 React + `@uiw` 的 13 个子依赖（rehype-prism-plus / rehype-raw / remark-gfm…）拖进 Worker 冷启动路径；且 `BodyFormat.ts` 有硬约束（文件头注释：被 `theme-kit` 用 plain `tsx` 跑、不能用 `@/` 别名），`@uiw` 纯 ESM + 大量子依赖在这条链路能否跑通未知。**Worker 变重 + 兼容风险。** |
| 全统一到 `marked` | 后台预览改 `marked` + 自搭样式/高亮 | 后台预览现是 `@uiw` 一行组件、自带 prose + prism；换 `marked` 要自己补整套预览样式和高亮，**后台体验倒退**。 |

**故：该优化的不是「渲染器」，是「渲染样式」。** 渲染器维持 2 个各司其职；前台阅读页把缺失的排版元素**手写补齐到 prose 水准**（颜色走 `--mf-*` 令牌），才是「不统一 + 效果差」里「效果差」的解法。

## ⚠️ 方案更正记录（2026-11-21 复核，第一期执行前）

原方案 D2/D3 假设「给站点 Tailwind 入口加 `@plugin '@tailwindcss/typography'` + 阅读页叠 `prose` 类」。**第一期执行时实测发现该前提不成立**，已由用户拍板改走**手写补齐**（选项 A）。硬证据：

- 阅读页样式唯一来源 `src/styles/front-site.css`（`FrontLayout.astro:13` 引入）**没有任何 Tailwind 指令**（无 `@import "tailwindcss"` / `@plugin` / `@source`，全文 grep 确认）。文件头注释明写「禁止在此文件里改写选择器」，其中 1112 行起 `/*! tailwindcss v4.3.3 */` 那段是**早期主题编译产物的冻结快照**，非活入口。
- 全仓活的 Tailwind 入口只有 `src/styles/admin.css`（后台）与 `themes/*/src/theme.css`（主题预览构建，无任何 `src/` 文件 import 它）。
- 所以：①往 `front-site.css` 加 `@plugin` 无效（它没有 `@import "tailwindcss"`，tailwind 的 postcss 插件不把它当编译入口）；②即便装插件、给 `.mf-rich-content` 叠 `prose` 类名也**拿不到样式**（`prose` 工具类只在 Tailwind 扫描内容出现才产出，阅读页 `.astro` 不在任何活入口的 `@source` 范围内）。
- 硬走插件 = 把前台从「冻结快照」改回「活 Tailwind 编译」，冲突 ADR-0066 决策 14 与 `front-site.css` 头部约定，回归面覆盖整套前台样式，与「只补阅读页排版」的小目标严重不匹配 → 否决。

**更正后的第一期落点**：在 `front-site.css` **手写维护区**（冻结编译块 1112 行之前）补齐 `.mf-rich-content` 缺失元素规则（`table` / `blockquote` / 任务列表 / 嵌套列表 / `hr`），颜色全走 `--mf-*`，**不装 `@tailwindcss/typography`**。详见 ADR-0087 D2。

## 方案：渲染器不动，前台阅读页样式手写补齐到 prose 水准

### 落点

- **层级**：`src/styles/front-site.css`（前台唯一来源，手写维护区）+ 必要时阅读页组件 `EntryPanel.astro` / `BookDetail.astro`（行级）。
- **分层约束**：纯 CSS，零新增依赖，不碰 `src/server` / `src/shared` 逻辑、不碰 `BodyFormat.ts` 渲染链路、不碰 API/D1/权限码。符合 AGENTS.md §3（无服务端逻辑改动）。
- **是否新增模块**：否。**不装 `@tailwindcss/typography`**（`package.json` 零改动）。

### 技术前提（已核实）

- 前台样式 = `front-site.css` = 「冻结编译块（1112 行起）+ 手写维护区（顶部到 1111 行）」。**只改手写维护区，绝不动冻结块**（文件头明令禁止）。
- `.mf-rich-content` 现有 3 条规则（`--mf-rich-block-gap` / `line-height:1.6` / 子元素间距）目前在冻结块里；本次在**手写区**新增作用域收窄的 `.mf-rich-content` 后代规则（如 `.mf-rich-content table`）补齐缺口，靠选择器特异度生效，不动冻结块。
- 颜色全走语义令牌 `--mf-text` / `--mf-accent` / `--mf-surface` / `--mf-border`，天然跟随白天/墨夜/暖色三主题岛（ADR-0067）。
- `marked` 已开 GFM：任务列表渲染成 `<li class="task-list-item"><input type="checkbox" disabled …>`，表格渲染成标准 `<table>`，手写规则可直接命中。

### 实施步骤

> 分两期。**第一期 = 站点阅读页**（步骤 1-2），本次执行；**第二期 = 后台一致化**（步骤 3），单独一期、本期不做。

**第一期（本次执行）：前台阅读页样式手写补齐**

1. **写 ADR（先行，已完成）**：`docs/novel-cms/adr/0087-markdown-render-style-unify-prose.md`，记录「渲染器维持 2 个不统一 + 前台手写补齐、否决 typography 插件路线」的取舍与硬证据。
2. **手写补齐 `.mf-rich-content` 缺失元素**（`front-site.css` 手写维护区，作用域收窄到 `.mf-rich-content` 后代，颜色走 `--mf-*`）：`table`（边框/斑马纹/内边距）、`blockquote`（左边框/底色）、GFM 任务列表 checkbox、嵌套列表缩进、`hr`。

**第二期（单独一期）：后台一致化**

3. **后台一致化**：后台 `@uiw` 预览颜色对齐后台主题令牌（`--wmde-*` 重映射，零依赖）。**已单独立 plan**：`docs/plan/2026-11-21-markdown-render-style-phase2-admin-wmde-tokens.md`（用户拍板 ①A 只对齐颜色 + ②连编辑器预览）。第一期采用手写补齐后，站点与后台 `@uiw` 是两套各自维护的样式，无法靠同一插件变量自动对齐（D2 否决插件的已知代价），第二期单独对齐。

### 影响面

- `src/styles/front-site.css`：手写维护区新增 `.mf-rich-content` 后代规则（`table` / `blockquote` / 任务列表 / 嵌套列表 / `hr`），颜色走 `--mf-*`。**不动冻结编译块**。
- `package.json`：**零改动**（不装插件）。
- `EntryPanel.astro` / `BookDetail.astro`：**预期零改动**（容器已有 `mf-rich-content` 类，手写规则直接命中；若实现中发现需钩子类再行级补充）。
- **不动**：`BodyFormat.ts` / `marked` / `@uiw` / API / D1 / 权限码 / RSS `content_html`。RSS 是独立 `.rss-page` 样式域，且本次规则收窄在 `.mf-rich-content` 后代，不影响 RSS。
- 被牵连调用方：所有渲染 `.mf-rich-content` 的阅读页组件（`EntryPanel`、`BookDetail`）。

### 上游隔离

- 新逻辑 = `front-site.css` 手写区新增 CSS 规则；不碰上游文件、不碰冻结块。
- 架构决策已记 **ADR-0087**（渲染器维持 2 个 + 前台手写补齐 + 否决插件路线，属可复核的架构取舍）。

### 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行为凑证据运行 `yarn test` / `typecheck` / `check` / 构建 / dev server。
- 自验用只读手段：
  - [ ] 实施后 `git diff --check` 无输出。
  - [ ] 浏览器验证（需用户 `dev-local.bat startbg` 起 dev）：阅读页打开一篇含**表格 / 代码块 / 引用块 / 任务列表 / 嵌套列表 / 行内代码**的 Markdown 章节，逐项确认补齐生效（表格有边框斑马纹、引用块有左边框底色、任务列表有 checkbox、嵌套列表有缩进、`hr` 有分隔线）。
  - [ ] 白天 / 墨夜 / 暖色三主题各切一遍，确认新元素色跟随 `--mf-*`、无硬编码色突兀。
  - [ ] RSS 页（`.rss-page`）打开确认未受影响（本次规则收窄在 `.mf-rich-content` 后代，RSS 不含该类）。
  - [ ] 后台编辑器预览（第二期）与站点阅读页视觉对比一致。

## 取舍决策（已拍板，2026-11-21）

三个取舍均**按建议**定案；第 3 项经复核后由「默认 prose」更正为「手写补齐」（见「方案更正记录」）：

| # | 取舍 | 决策 | 期数 | 后续处理 |
| --- | --- | --- | --- | --- |
| 1 | 范围 | **只做站点阅读页** | 第一期（本次） | 后台一致化 = **第二期**，本期不做；待第一期上线 + 阅读页视觉验收通过后，用户另行发起第二期（实施步骤第 3 步） |
| 2 | ADR | **写** | 第一期（先行，已完成） | `docs/novel-cms/adr/0087-markdown-render-style-unify-prose.md`，否决「统一渲染器」与「typography 插件」的取舍入档 |
| 3 | 样式落地方式 | **手写补齐到 prose 水准（否决插件路线）** | 第一期 | 不装 `@tailwindcss/typography`，在 `front-site.css` 手写区补 `table`/`blockquote`/任务列表/嵌套列表/`hr`，颜色走 `--mf-*`；视觉不满意在第一期范围内微调这些规则，不另开一期 |

### 后续处理（跨期跟踪）

- **第二期（后台一致化）**：独立一期，本期**不执行**。入口 = 实施步骤第 3 步；前置 = 第一期阅读页视觉验收通过。第一期手写补齐后，站点与后台 `@uiw` 各自维护，第二期单独对齐。
- **ADR**：`0087-markdown-render-style-unify-prose.md` 已产出，是本期代码的前置。
- **视觉微调**：手写规则上线后若与阅读主题紧凑风有出入，在第一期范围内直接调这些规则，不另开一期。

## 完成记录（第一期，2026-11-21；浏览器视觉验收待做）

- 实际改动文件（第一期）：
  - `docs/novel-cms/adr/0087-markdown-render-style-unify-prose.md`（新增，第 1 步 ADR）
  - `src/styles/front-site.css`（手写维护区 774 行起新增 `.mf-rich-content` 后代规则，`git diff --stat` = +73/-1，第 2 步）
  - `docs/plan/featureList.md`（本方案行 📋→🔨 + 口径更正）
  - 本 plan 文档（口径更正记录 + 步骤改写）
- 证据：
  - `git diff --check` 无输出（尾随空白干净）。
  - `git diff --stat src/styles/front-site.css` = `74 +++...+ | 73 insertions(+), 1 deletion(-)`。
  - 落点核对：新增规则全在手写维护区（774–847 行），冻结编译块 banner `/*! tailwindcss v4.3.3 */` 从 1112 顺移到 1184，**未被破坏**（只读 grep 确认）。
  - 命中核对：阅读页正文容器均带 `mf-rich-content` 类——`EntryPanel.astro:81`/`:83`、`BookDetail.astro:70`/`:121`，新规则会作用到正文。
- 结果：`table`（边框/表头底色/斑马纹/单元格内边距）、`blockquote`（左边框/底色/缩进/muted）、GFM 任务列表（去符号 + checkbox accent-color）、嵌套列表缩进（`li > ul, li > ol` + 末项去距）、`hr`（令牌化细线）五类元素补齐，颜色全走 `--mf-text`/`--mf-accent`/`--mf-surface`/`--mf-border`，作用域收窄在 `.mf-rich-content` 后代、不污染站点点缀区/RSS 区。**未装 `@tailwindcss/typography`**（`package.json` 零改动）。
- 遗留（第一期收尾）：
  - [ ] 浏览器视觉验收（需用户 `dev-local.bat startbg`）：阅读页含表格/引用块/任务列表/嵌套列表/`hr`/行内 code/代码块的章节逐项确认；白天/墨夜/暖色三主题各切一遍确认新元素色跟随 `--mf-*`；RSS 页确认未受影响。
  - [ ] 验收通过后本行与 featureList 回写 ✅（须绑浏览器证据）。
- 第二期（后台一致化）：未执行，单独一期，待用户另行发起。

## 方案更正前的原口径（存档，已被上文「方案更正记录」取代）

原第 2–5 步为「装 `@tailwindcss/typography` → 站点入口加 `@plugin` → `.mf-rich-content` 叠 `prose` → prose 色映射 `--mf-*`」。第一期执行时实测发现前台无活 Tailwind 入口（`front-site.css` 是冻结编译快照），插件 + `prose` 类落不了地，用户拍板改手写补齐（选项 A），原步骤作废。
