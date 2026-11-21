## 功能：Pi 笔记标签（settings 动态管理）+ Markdown 编辑器升级

- **状态**：已实现（2026-11-21；核心链路完成，证据见「完成记录」；C2 的改色 UI / 删前占用计数、worker 测试为遗留项）
- **日期**：2026-11-21

### 背景与用户决策

用户提出两点优化：
1. 笔记标题可改（现状已是可编辑 Input，落库空标题兜底 `"Untitled"`，仅需确认语义）+ 额外加一个**标签**标记笔记属性，标签在 **settings kv 动态管理**。
2. 编辑器「太简单」，换成 **Markdown 编辑器**。

三项拍板（AskUserQuestion 已确认）：
- **标签模型**：多标签（一篇贴多个标签）。
- **管理界面**：后台设置页新增分区。
- **字典存储**：**存 `settings` 表（全局共享）**。

> ⚠️ 用户明确接受的取舍：`settings` 表是全站单份，标签字典**跨用户共享**。而 Pi 全系（笔记/事实/任务）按 `owner_user_id` 隔离——A 用户建的标签 B 用户也可见可用。这是用户拍板的全局语义，ADR 记录备查；笔记**引用**了哪些标签仍随笔记按 owner 隔离（A 给笔记贴的标签不影响 B 的笔记）。

### 落点

- 层级：`src/server`（settings 读写 + notes store）+ `src/pages/[adminPath]/ajax`（端点）+ `src/components/admin`（settings 分区 + 笔记编辑器）+ `src/shared`（Schema/常量/URL）+ `migrations`（0211 权限码种子）。
- 分层约束：server 只碰 D1/settings；React 组件不 import server；共享类型/Schema 放 `src/shared/Pi.ts`。
- 不新增模块；复用既有 `settings` 表与 `AdminMarkdownEditor`，禁造轮子。

### 查重与扩展点

- **编辑器**：项目已有全功能 `src/components/admin/shared/AdminMarkdownEditor/`（`EditorFormatToolbar` 工具栏 + 标注标记 + `AdminCodeEditor` 高亮源码框 + 预览开关），已被 8 处复用 → **直接替换 `PiWriterEditor`**，不新写编辑器。
- **标签字典**：复用 `settings` 表（`category → JSON`，`readSettingsCategory`/`writeSettingsCategory` 已有）。
- **笔记标签字段**：复用 `pi_note` 已预留扩展列 `ext1`（迁移 0204 建表即有），**无需新表/新列**。
- **设置分区**：`ADMIN_SETTINGS_SECTIONS`（`src/shared/AdminSettingsNavigation.ts`）加一项 + `SettingsApp.tsx` 加 `<section>`。
- **权限码**：设置分区读写走新码还是复用，见「关键取舍」。加分区不等于加权限码；`settings` 页面本身已有 `AdminPageGuards` 登记，无需新增页面守卫。

### 数据模型

- **字典**：`settings` 表 `category = "pi_note_tags"`，`data` = JSON 数组 `[{id, name, color?}]`。上限 50 个标签，`name` 1–30 字符，`color` 可选（无则前端用稳定配色，参照记忆页分类）。
- **笔记引用**：`pi_note.ext1` = JSON 数组 `string[]`（标签 id）。上限 10 个/篇。
- **标题**：`pi_note.title` 已存在且编辑器已可编辑；空标题落库仍用固定 `"Untitled"`（ADR-0085 取舍，保持）。**本功能不改标题逻辑**，仅确认语义（用户「标题可改」现状已满足）。

### 改动规格（逐文件、函数级）

#### A. 共享（Schema / 常量 / URL）

| 编号 | 文件 | 改动 |
|---|---|---|
| A1 | `src/shared/Pi.ts` | 加 `PiNoteTag` 接口 `{id, name, color?}`；`piNoteTagDictionarySchema`（数组 ≤50、name 1–30、color 可选正则）；`piNoteTagsFieldSchema`（笔记引用 ≤10、去重）；`piNoteUpdateSchema`/`piNoteOverwriteSchema`/`createNoteSchema` 加可选 `tags: string[]` |
| A2 | `src/shared/Constants.ts` | 加 `SETTINGS_CATEGORIES.PI_NOTE_TAGS = "pi_note_tags"`；权限码取舍结果（见下） |
| A3 | `src/shared/StringUtils.ts` | 加 `ajaxPiNoteTags`（`/admin/ajax/pi/note-tags`） |

#### B. 后端

| 编号 | 文件 | 改动 |
|---|---|---|
| B1 | `src/server/pi/store.ts` | `createNote`/`updateNote`/`overwriteNote` 读写 `ext1`（JSON string[] 序列化/解析）；list 映射回 `tags: string[]` |
| B2 | `src/server/pi/handlers.ts` | note 系列 handler 直接透传 `parsed.data`（schema 含可选 `tags`）→ 自动带 `tags`；**字典读写未加在 handlers.ts**，改落独立新模块 `src/server/pi/note-tags.ts`（`loadPiNoteTags`/`savePiNoteTags`，符合上游隔离：不污染 handlers），供端点调用 |
| B3 | `src/shared/Pi.ts` 类型 | `PiNote` 加 `tags: string[]` |
| B4 | `src/pages/[adminPath]/ajax/pi/note-tags.ts` | GET 读字典 + PUT 写字典，**两端都守 `content:settings:manage`**（全仓无 `CONTENT_SETTINGS_READ`、D5 禁新增码，故读写同码；无该码用户 GET 得 403 → 前端静默空候选） |
| B5 | `migrations/0211_*.sql` | 仅当新增权限码时建种子（三镜像 + ADR-0086 注释）；复用现有码则**无迁移** |

#### C. 前端 — 设置分区

| 编号 | 文件 | 改动 |
|---|---|---|
| C1 | `src/shared/AdminSettingsNavigation.ts` | `ADMIN_SETTINGS_SECTIONS` 加 `{icon:"tags", id:"pi-note-tags", nameKey:"settings.piNoteTags"}` |
| C2 | `src/components/admin/settings/PiNoteTagsSettingsApp/`（新） | 标签 CRUD：列表（名称 + 配色点）+ 新增 + 改名/改色 + 删除（删前提示「N 篇笔记在用」，删除只摘字典、笔记 `ext1` 悬空 id 渲染时过滤）。走独立 ajax（C2 自管 fetch），不塞进 `SettingsApp` 的 `feed.onSubmit` 重表单 |
| C3 | `src/components/admin/settings/SettingsApp.tsx` | 加 `<section id="pi-note-tags">` 渲染 `PiNoteTagsSettingsApp` |

#### D. 前端 — 编辑器升级 + 标签 UI

| 编号 | 文件 | 改动 |
|---|---|---|
| D1 | `src/components/admin/pi/PiNoteEditor.tsx` | 内容区 `PiWriterEditor` → `AdminMarkdownEditor`（保留 Cmd+B/I/K 快捷键由 AdminMarkdownEditor 工具栏接管）；加标签多选 UI（Badge + 下拉，复用 `AdminSelect` multi 或 Badge 输入，落 `ext1`）；预览侧任务勾选经 `PiMarkdownWithTasks` 等价能力迁到 AdminMarkdownEditor 预览（见取舍） |
| D2 | `src/components/admin/pi/PiWriterEditor.tsx` | 评估保留（`taskStats`/`toggleTaskLine` 仍被引用）或迁移后删除；不删则仅 PiNoteEditor 不再 import |
| D3 | `src/components/admin/pi/PiNotesTab.tsx` | 左栏行加标签 Badge（稳定配色）+ 可选按标签筛选 |
| D4 | `src/components/admin/shared/AdminMarkdownEditor/index.tsx` | 视取舍可能加可选 `onToggleTask`/任务勾选预览（改共享组件需谨慎，默认倾向不动） |
| D5 | `src/shared/i18n/{zh-CN,en}.ts` | `settings.piNoteTags` + 标签编辑/笔记标签 UI 键（双语，写完 grep 两份确认） |

### 影响面

- `PiNoteEditor.tsx` 换编辑器是本功能最大风险点：自动保存（退避/Cmd+S/离开 flush/beforeunload）与 `taskStats`/任务勾选必须无回归。
- `settings` 表新增一个 category，不影响既有 category。
- note 端点加 `tags` 字段为**可选**，旧客户端不发 `tags` 时保持兼容（schema `.optional()`，落库默认 `[]`）。
- D1 查询：`ext1` 读写为单行 JSON 解析，无新增全表扫描；`settings` 点查走主键 `category`。

### 上游隔离

- 新逻辑放新文件（`note-tags.ts`、`PiNoteTagsSettingsApp/`）；上游文件（`AdminMarkdownEditor`、`SettingsApp`、`AdminSettingsNavigation`、`store/handlers`）只插行级改动。
- 架构决策：**需写 ADR-0086**（标签字典存全局 settings 的跨用户语义 + ext1 存引用 + 复用 AdminMarkdownEditor），迁移注释引用 `ADR-0086`。

### 关键取舍（审核时请明确）

1. **标签字典端点权限**：新增 `content:pi-note-tags:read|manage`（三镜像 + 迁移 0211 + ADR-0086）**还是复用** `content:pi-notes:read|manage`。**推荐复用 notes**（标签是笔记属性、非独立资源，避免权限码膨胀）。
2. **预览侧任务勾选**：把 `PiMarkdownWithTasks` 的 li+input 勾选能力**迁进 AdminMarkdownEditor 预览**（改共享组件加可选 `onToggleTask` prop）**还是保留 Write/Preview 分段**（编辑用 AdminMarkdownEditor 源码框、预览沿用 PiMarkdownWithTasks）。**推荐后者**（不动共享组件、保留 talorys Write/Preview 分段交互、影响面最小）。
3. **`PiWriterEditor.tsx` 去留**：迁完后删除，还是保留文件（`taskStats`/`toggleTaskLine` 被别处引用）。**推荐按引用情况定**，无引用则删。
4. **左栏按标签筛选**：本功能做（列表加筛选下拉）**还是只做 Badge 展示**、筛选留后续。**推荐只做 Badge 展示**（控制本功能范围）。

### 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`。
- [ ] 写出 unit 测试（tags schema 边界 ≤10/去重/字符）+ worker 测试（note-tags GET/PUT 守卫、note ext1 读写、旧客户端无 tags 兼容）
- [ ] 只读探针：`EXPLAIN QUERY PLAN` 记录 note 读 `ext1` 与 `settings` 点查
- [ ] i18n 双向核对新增键

### 完成记录（做完后补，必须绑定真实证据）

**已实现（代码证据：`git diff HEAD --stat` 2026-11-21）**
- 已跟踪改动 16 文件 +441/−412，未跟踪新文件 7 个（`piTagColors.ts`、`PiTagBadge.tsx`、`PiNoteTagsSettingsApp/`、`note-tags.ts`×2、ADR-0086、本计划）。
- A1 `Pi.ts`（PiNoteTag + 三个 schema + create/update/overwrite 加 `tags`）；A2 `Constants.ts`；A3 `StringUtils.ts`；B1 `store.ts`（create/update/overwrite 读写 `ext1` + `rowToNote` 映射）；B2 note handler 直传 `parsed.data` 透传 tags、字典读写落 `server/pi/note-tags.ts`；B3 `PiNote.tags`；B4 端点 GET/PUT；C1 导航；C3 `SettingsApp` section；C2 `PiNoteTagsSettingsApp`（增/改名/删，悬空 id 渲染过滤）；D1 `PiNoteEditor` 换 `AdminMarkdownEditor`（`hidePreview`）+ 标签多选 UI（`PiTagBadge` + `AdminSelect` 单选取添加）；D3 `PiNotesTab` 取字典 + 传 `tags` + 左栏 Badge；D5 i18n 双份键（grep 两文件均存在）。
- 静态校验：`tsc --noEmit` exit 0（含 `tests/unit/pi-schema.test.ts`）。
- 单测已写（按「测试只写不跑」，未触发 vitest）：`tests/unit/pi-schema.test.ts` 新增 `piNoteTagsFieldSchema`（去重、去重后 ≤10、空串/64 字符边界）与字典 schema（去重、≤50、name 1–30、color #RRGGBB、载荷 `{tags}`）两段。

**遗留（未做，需另开任务）**
- C2 的「改色 UI」（`PiNoteTag.color` 目前只在 schema 接受、`tagTone` 按 name 哈希，无取色器）与「删前提示 N 篇笔记在用」（无占用计数查询）。
- 计划「验证」段的 worker 测试（note-tags GET/PUT 守卫、ext1 读写、旧客户端无 tags 兼容）未写。
- 左栏按标签筛选：按取舍 4 推荐**不做**（仅 Badge 展示），已符合。

**后续修复（2026-11-21，见 `2026-11-21-pi-notes-list-actions-and-layout.md`）**
- 设置页「添加标签」在局域网 http 源恒报网络错误：`crypto.randomUUID` 仅安全上下文可用，改 `newPiNoteTagId()`（`crypto.getRandomValues`）。
- 设置页删除标签确认按钮的 `common.delete` 键原本缺失（显示原始键名），已补双语。

> ⚠️ 状态标 ✅ 已完成前，上面「证据」必须有真实内容。没有证据 = 虚假报备，会被 `/process-log-audit` 抽查打回。
