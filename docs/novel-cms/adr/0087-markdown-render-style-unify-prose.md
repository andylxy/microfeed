# ADR-0087: Markdown 渲染样式——前台阅读页手写补齐到 prose 水准（渲染器维持 2 个不合并；否决 typography 插件路线）

现状：站点阅读页的 Markdown 渲染链路是 `marked.parse()`（`src/shared/BodyFormat.ts`）产出 HTML 字符串 → `<div class="mf-rich-content"><Fragment set:html={...} /></div>`，样式靠手写 `.mf-rich-content` CSS。用户反馈「展示效果不是很好」。调查后发现根因**不是渲染器**，而是样式缺口：`.mf-rich-content` 只覆盖 3 条规则（line-height / 子元素间距 / h1-h3 字号），`table` / `blockquote` / task-list / 嵌套列表缩进 / `hr` / 行内 code 等全靠浏览器默认，故观感差。

只读调查证据（2026-11-21）：

- 全仓实际**只有 2 个 Markdown 渲染器**，非 3 个：`marked@18`（直接依赖，仅 `BodyFormat.ts`，服务端/Worker，产 HTML 字符串）+ `@uiw/react-markdown-preview@5`（直接依赖，3 处后台组件 `AdminMarkdownEditor` / `AdminMarkdownPreview` / `PiMarkdownWithTasks`）。`react-markdown@10` 是 `@uiw` 的**传递依赖**，`src/` 内零直接 import，不构成第 3 个维护对象。
- 两个渲染器角色不重叠：`marked` = 站点阅读页 HTML 字符串 + RSS `content_html` + 搜索索引 + 字数统计；`@uiw` = 后台 React 实时预览。`BodyFormat.ts` 经 theme-kit 用 plain `tsx` 运行，**不能用 `@/` 别名**，且运行在 Worker，无法引入 React 组件。
- Tailwind v4 为 CSS-first，无 `tailwind.config.*`，插件经 `@plugin` 加载（先例 `admin.css:6-7`）。`@tailwindcss/typography` **未安装**。
- 阅读页暗色/主题经 `.dark` + `--mf-*` CSS 变量（`theme.css:38`），不能直接叠 `prose-invert`。
- **前台阅读页不走活的 Tailwind 编译（否决插件路线的关键，2026-11-21 实测）**：阅读页样式唯一来源 `src/styles/front-site.css`（`FrontLayout.astro:13` 引入）**没有任何 Tailwind 指令**（无 `@import "tailwindcss"` / `@plugin` / `@source`，全文 grep 确认）。文件头注释明写「从 `themes/feed-zh` 原样搬运，**禁止在此文件里改写选择器**」，其中 1112 行起 `/*! tailwindcss v4.3.3 */` 那段是**早期主题编译产物的冻结快照**，非活入口。ADR-0066 决策 14 亦确认前台外观唯一来源是这份 CSS + 前台组件，主题配置不再影响前台。全仓活的 Tailwind 入口只有 `src/styles/admin.css`（后台）与 `themes/*/src/theme.css`（主题预览构建，无任何 `src/` 文件 import）。

- 状态：Accepted（2026-11-21 用户拍板 3 项取舍全按推荐：范围=仅站点、写 ADR=第一期先行、样式=补齐到 prose 水准；同日复核后追加裁决——前台**否决 typography 插件路线，改手写补齐**，见 D2）
- 关联：ADR-0086（后台笔记编辑器，属第二期范围，互不冲突）、ADR-0066（前台冻结 CSS 架构，本次遵循）、ADR-0067（阅读页主题岛 `--mf-*` 令牌，本次颜色全部走它）
- 依据：`src/shared/BodyFormat.ts`、`src/styles/front-site.css`（`.mf-rich-content` 冻结块 1112+ / 手写区 757-773 `.mf-reader-body`）、`src/layouts/FrontLayout.astro:13`、`src/components/front`（`EntryPanel.astro` / `BookDetail.astro`）、`docs/plan/2026-11-21-markdown-render-style-unify-prose.md`

## 决策

### D1 渲染器维持 2 个，不统一成 1 个
`marked` 与 `@uiw` **都保留**。二者服务不同端（服务端字符串 vs 浏览器 React）、不同场景（站点阅读页/RSS/搜索 vs 后台预览），且存在硬约束（`BodyFormat.ts` plain-tsx 无别名 + Worker 不能上 React）。**统一渲染器只会增加成本、不降成本**，故明确否决合并。

否决的两条合并路径：
- **全 `@uiw`**：需在 Worker 里跑 React 组件，`BodyFormat.ts` 的 plain-tsx + 无别名约束直接冲突，Worker 体积变重，RSS / 搜索索引 / 字数统计的纯字符串场景全被拖累。
- **全 `marked`**：后台预览要从 React 实时组件倒退成「marked 产字符串 → dangerouslySetInnerHTML」，失去 `@uiw` 内置的 prose + prism 高亮，后台体验倒退。

### D2 样式补齐到 prose 水准：前台手写 CSS，否决 typography 插件路线
真正的优化点是补齐渲染**样式**缺口，让阅读页观感达到成熟排版（prose）水准。**落地方式是手写 CSS，不是 Tailwind `@tailwindcss/typography` 插件**。

否决插件路线的硬证据（2026-11-21 实测）：`@plugin` 只在**活的 Tailwind 入口**（含 `@import "tailwindcss"`）里生效，而前台阅读页样式唯一来源 `front-site.css` 没有任何 Tailwind 指令、是冻结编译快照，tailwind 的 postcss 插件不会把它当编译入口；且 `prose` 工具类只在 Tailwind 扫描内容出现才产出，阅读页 `.astro` 不在任何活入口的 `@source` 范围内——**即便装插件、叠 `prose` 类名也拿不到样式**。硬走插件等于把前台从「冻结快照」改回「活 Tailwind 编译」，直接冲突 ADR-0066 决策 14 与 `front-site.css` 头部「禁止改写选择器」约定，回归面覆盖整套前台样式，与「只补阅读页排版」的小目标严重不匹配。故否决。

**采用：在 `front-site.css` 手写维护区**（冻结编译块 1112 行之前、与现有 `.mf-reader-body` / 全局 `p`/`ul`/`a`/`code`/`pre` 规则同区）**补齐缺失元素规则**：`table`（边框/斑马纹/内边距）、`blockquote`（左边框/底色）、GFM 任务列表 checkbox、嵌套列表缩进、`hr`。沿用同区既有写法（`pre`/`code`/`a` 都是手写令牌化规则），颜色全部走语义令牌。

- **颜色走 `--mf-*`**：正文 `--mf-text`、链接 `--mf-accent`、引用/斑马纹/代码底 `--mf-surface`、边框 `--mf-border`——天然跟随白天/墨夜/暖色三主题岛（ADR-0067），不引入硬编码色。
- **作用域**：新增规则一律收在 `.mf-rich-content` 后代选择器下（如 `.mf-rich-content table`），不污染全局元素，避免影响站点点缀区/RSS 区。
- **不装 `@tailwindcss/typography`**：`package.json` 零新增依赖。

### D3 范围第一期仅站点阅读页，后台 `@uiw` 留第二期
第一期只动站点阅读页样式（`front-site.css` 手写区补齐 + 必要时阅读页容器类微调），**不碰** `BodyFormat.ts` / `marked` / `@uiw` / API / D1 / 权限码 / RSS `content_html`。**后台 `@uiw` 一致化留第二期**（等第一期上线 + 阅读页视觉验收通过后用户另行发起）。第一期采用手写补齐后，站点与后台 `@uiw`（自带 prose）是两套各自维护的样式，无法靠同一插件变量自动对齐——这是 D2 否决插件的已知代价，留第二期单独对齐。