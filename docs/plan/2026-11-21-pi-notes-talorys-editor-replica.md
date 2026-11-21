## 功能：Pi 笔记页 1:1 复刻 talorys 编辑器（用户选项 B）

- **状态**：已完成（实现 + 静态验证通过；真机端到端待用户启动 dev 后验证，见「完成记录」）
- **日期**：2026-11-21

### 背景与用户决策

用户要求复刻 `/admin/pi/notes/` 使其与 talorys 笔记页布局 + UI 交互 1:1 一致，使用项目组件风格、不用原生组件，且明确「不自由发挥、不自作聪明」。

AskUserQuestion 三选项（A 纯前端一致 / B 完整 1:1 / C 仅左栏），用户选 **B 完整 1:1**——含后端覆盖写入、projects 资源 CRUD、WriterEditor 内联编辑 + 自动保存、ProjectsDialog。

**权威参照（按源码，非截图）**：

- `D:/git/AiCode/talorys/apps/web/src/pages/NotesPage.tsx`（423 行，最后提交 `b6c5d3e` 2026-11-06）
- 子组件：`WriterEditor.tsx`（291 行，含 `taskStats` / `toggleTaskLine` / 镜像高亮 / focus mode）、`Markdown.tsx`（87 行，`taskComponents` 勾选任务）、`ui/index.tsx`（272 行，Button/Badge/Select/Dialog/ConfirmDialog/Spinner/ErrorNotice）
- 数据链路：`hooks/queries.ts:116-126`（useNotes/useProjects）、`packages/shared/src/schemas.ts:79-95`（Note/Project 类型）
- 截图 `docs/screenshots/memory.png` 提交 2026-10-10（`37b8436`），比源码旧 27 天，不作为基准。

**上一轮拍板已被选项 B 覆盖**：`2026-11-20-pi-notes-memory-talorys-rework.md` §用户拍板「右栏只读预览 + 追加，不换内联编辑器」——本轮用户明确选 B（移植 WriterEditor + 自动保存），以本轮决策为准。

### 落点

- 层级：`src/server/pi/`（新 projects handler/store）+ `src/shared/Pi.ts`（类型/schema）+ `src/pages/[adminPath]/ajax/pi/`（新 projects 路由 + notes PUT 覆盖分支）+ `src/components/admin/pi/`（前端组件）+ `src/shared/i18n/{zh-CN,en}.ts` + `migrations/0210_*` + `docs/novel-cms/adr/0085-*`。
- 分层约束：server 只用绑定/D1/运行时；React 不 import server；shared 中立。新逻辑放 Pi 自有文件（`src/server/pi/`、`src/components/admin/pi/` 为 0077 起本仓自有，可整文件写）；上游文件（`Constants.ts` / `rbac/seed.ts` / i18n / `StringUtils.ts` / `RbacPermissionDocs.ts`）只行级插入。
- 是否新增模块：否（Pi 模块内扩资源，不建新后台页面）。

### 查重与扩展点

- 既有实现：`PiNotesTab.tsx`（453 行，只读预览 + 追加弹窗）、notes 三路由（index / [id] / search）、`Pi.ts` 的 `PiNote` + 两个 schema、`store.ts:480-646` 的 6 个 notes store 函数、`PiDeleteDialog.tsx`。
- 对应扩展点：**加 API 端点**（projects CRUD）、**加 D1 迁移**（0210）、**加权限码**（projects read/manage 三镜像 + ADR）、**改既有端点语义**（notes PUT 覆盖）。
- 无需 `AdminPageGuards.ts` 登记（projects 是 notes 页内弹窗，不是独立页面）。
- 可复用组件（禁造轮子，来自 talorys `ui/index.tsx` 的项目对应物）：`Button`、`Badge`、`Input`、`Select`（项目有 `AdminSelect`）、`Dialog`（项目 `AdminDialog`）、`ConfirmDialog`（项目 `PiDeleteDialog` 或新增通用）、`EmptyState`、`Spinner`（项目有）、`ErrorNotice`（项目需确认对应物）。

### 改动规格（逐文件、函数级）

#### A. 后端 — 覆盖写入（与 talorys 一致 PATCH 语义）

| #  | 文件                                             | 现状                                                  | 目标                                                                                                                                                                                    |
| -- | ---------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1 | `src/shared/Pi.ts:285-291`                     | `piNoteUpdateSchema`：content 追加语义                   | 新增 `piNoteOverwriteSchema`（`content` max `PI_NOTE_CONTENT_MAX`，允许空串 = 清空，`title`/`projectKey` 可选），或给 update schema 加 `mode:"overwrite"` 分支。保留原追加 schema 不删（既有调用方/测试兼容）                |
| A2 | `src/server/pi/store.ts:549-585`               | `updateNote` 用 `content = content \|\| ? \|\| ?` 追加 | 新增 `overwriteNote(db, owner, id, {content, title?, projectKey?})`：`UPDATE ... SET content = ?, ...`（整段覆盖，不拼接 separator），保留 `updateNote` 追加函数供旧调用方；两函数同 `too_long` 判长但 overwrite 判新值长度 |
| A3 | `src/server/pi/handlers.ts:399-414`            | `updatePiNoteHandler` 只追加                           | 新增 `overwritePiNoteHandler` 或 update handler 按 `mode` 分派；返回 `PiNote`，404/400 语义照旧                                                                                                     |
| A4 | `src/pages/[adminPath]/ajax/pi/notes/[id].ts`  | PUT 走追加                                             | PUT 增 body `mode:"overwrite"` 分支（或新增 `PATCH` 导出）；前端自动保存走覆盖分支                                                                                                                          |
| A5 | `tests/worker/pi-endpoints-d1.test.ts:148-162` | 1 个 it 验证「建→追加→FTS→删」                               | 增 1 个 it：建→覆盖写入（断言新 content 完全替换旧值、非追加）→FTS 命中新词→删；原追加用例保留                                                                                                                            |

#### B. 后端 — projects 资源（与 talorys 一致 Project）

| #   | 文件                                                               | 目标                                                                                                                                                                                                                                                                     |                     |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| B1  | `docs/novel-cms/adr/0085-*.md`                                   | 先落 ADR（状态 Accepted）：记录「note content 覆盖语义 + projects 资源 + projectKey 外键化」决策；迁移注释引用 `ADR-0085`，`scripts/check-adr.ts` 要求编号文件先存在                                                                                                                                          |                     |
| B2  | `migrations/0210_schema_pi_note_project.sql`                     | 建 `pi_note_project(id, owner_user_id, name, status, description, created_at, updated_at)`；status 四态 `active/paused/completed/archived`（与 talorys 一致 `PROJECT_STATUSES`）；索引 `(owner_user_id, id)`；注释带 `ADR-0085`。`pi_note.project_key` 存 project id（空 = No project），不改表结构 |                     |
| B3  | `src/shared/Pi.ts`                                               | 新增 `PiProject` 类型（与 talorys 一致 `Project`：id/name/description/status/createdAt/updatedAt）、`PI_PROJECT_STATUSES`、`piProjectCreateSchema`（name 1–200、description 0–2000、status 可选）、`piProjectUpdateSchema`（name/description/status 可选）                                      |                     |
| B4  | `src/server/pi/store.ts`（新函数）                                    | `listProjects` / `createProject` / `updateProject` / `deleteProject`（owner 隔离，SQL 走 `pi_note_project_owner` 左前缀；删除 project 时把引用它的 `pi_note.project_key` 置空 — 与 talorys 一致「notes are kept and simply unassigned」）                                                         |                     |
| B5  | `src/server/pi/handlers.ts`（新函数）                                 | `listPiProjectsHandler` / `createPiProjectHandler` / `updatePiProjectHandler` / `deletePiProjectHandler`（fast-fail、404/400 沿用 `PI_ERRORS`）                                                                                                                             |                     |
| B6  | `src/pages/[adminPath]/ajax/pi/projects/index.ts`、`[id].ts`（新文件） | GET 列表 / POST 新建 / PUT 改状态名描述 / DELETE，守卫 `CONTENT_PI_PROJECTS_READ/MANAGE`，沿用 notes 路由的 `requireRbac` + `serviceError` 范式                                                                                                                                             |                     |
| B7  | `src/shared/StringUtils.ts:493-497` 邻区                           | 加 `ajaxPiProjects()` / `ajaxPiProject(id)` 两方法（行级插入）                                                                                                                                                                                                                   |                     |
| B8  | `src/shared/Constants.ts:355` 邻区                                 | 加 `CONTENT_PI_PROJECTS_READ: 'content:pi-projects:read'` / `CONTENT_PI_PROJECTS_MANAGE: 'content:pi-projects:manage'`（行级插入）                                                                                                                                            |                     |
| B9  | `src/server/rbac/seed.ts:97-98` 标记区                              | 加两条 `RBAC_PERMISSIONS`（`yarn rbac:gen` 会按 Constants 重铺；标记区内只放条目不写注释）                                                                                                                                                                                                   |                     |
| B10 | `migrations/0210_*` 或独立 0211                                     | 权限码种子：`ext_permission_nodes`（2 code 叶子）+ `ext_permissions`（2 条），父节点挂 `pn_pi`，与 notes 两条同级；带 `ADR-0085`                                                                                                                                                                 |                     |
| B11 | `src/shared/RbacPermissionDocs.ts:620` 邻区                        | 补 \`content:pi-projects:read                                                                                                                                                                                                                                           | manage\` 两条文档（行级插入） |
| B12 | `tests/worker/pi-endpoints-d1.test.ts`                           | 新 describe：project 建→改 status→列表→删（断言删后引用它的 note.project_key 置空）                                                                                                                                                                                                       |                     |
| B13 | `tests/unit/pi-schema.test.ts:118-140` 邻区                        | 新 describe：`piProjectCreateSchema` / `piProjectUpdateSchema` 边界 + `piNoteOverwriteSchema` 空串允许                                                                                                                                                                         |                     |

#### C. 前端 — 1:1 复刻（照 NotesPage.tsx）

| #  | talorys 源码位置                            | microfeed 落点                                     | 复刻内容                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -- | --------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1 | `WriterEditor.tsx`（291 行）               | 新 `src/components/admin/pi/PiWriterEditor.tsx`   | 移植：透明 textarea 覆盖语法高亮镜像层、`taskStats` / `toggleTaskLine`（纯函数，含 fenced code 排除）、TASK_RE/LIST_RE、focus mode 当前段落高亮、`useImperativeHandle` 的 focus/toggleTaskAtCursor/insertTask、快捷键（Cmd+Enter 切任务、Cmd+B/I、Tab 缩进、Enter 续列表、点击 [ ] 切换）。样式类按项目色 token 重写（不照搬 talorys 的 `w-*` CSS 变量，改用 Tailwind 项目类），但行为与快捷键**逐项照搬**                                                                                                                |
| C2 | `NotesPage.tsx:32-110`（左栏）              | 改 `PiNotesTab.tsx`                               | 布局 `flex h-full` + 左 aside `w-80 border-r`（选中笔记时移动端 hidden）+ 右 section；左栏顶部 `h1` + FolderKanban（管理项目）与 Plus（新建）两个 icon 按钮；搜索 Input `h-9 pl-9` **200ms 防抖**（去掉当前搜索按钮）；列表项 `taskStats` 徽章（done/total，全完成 success 色）+ 两行摘要（`relativeTime · content` 去 markdown slice 120，`line-clamp-2`）；error → 重试空态、isLoading → Spinner、空态区分「无匹配/无笔记」两种文案；**取消 project_key 分组**（talorys 左栏是扁平列表）                                               |
| C3 | `NotesPage.tsx:119-335`（NoteEditor）     | 新 `src/components/admin/pi/PiNoteEditor.tsx`     | 顶部工具条 `h-12 border-b`：移动端返回、Write/Preview 分段切换（aria-pressed）、Focus mode（localStorage `microfeed.pi.notes.focus`）、Add todo、保存状态 role=status（保存失败 Badge danger / Saving… / Unsaved Badge warning / Saved）、删除 icon、Save 按钮（disabled=!dirty）；内容区 `max-w-[44rem]`：title input（maxLength 300）、NoteMeta（Edited 相对时间 + 词数 + 阅读分钟 + 任务进度条）、Project `AdminSelect`（w-44 h-8 text-xs）、edit→PiWriterEditor / preview→Markdown（任务可勾选）/ 空→提示 |
| C4 | `NotesPage.tsx:114-117,159-232`（自动保存）   | `PiNoteEditor.tsx`                               | dirty 判定（trim 标题或「Untitled」兜底）、`autosaveDelay(failures) = min(1000*2^failures, 60000)`、saveRef + dirty effect 延时保存、离开 flush pending、Cmd+S 手动保存、`beforeunload` 未保存警告、删除 `deleted` ref 防离开重存；保存走 A 的覆盖分支                                                                                                                                                                                                                        |
| C5 | `NotesPage.tsx:359-422`（ProjectsDialog） | 新 `src/components/admin/pi/PiProjectsDialog.tsx` | Dialog「Projects」+ 新建表单（name maxLength 200 + Add）+ 列表（name + status Select 四态 + 删除 icon）+ 删除 ConfirmDialog（文案含「tasks and notes are kept and simply unassigned」）。全部用项目 `AdminDialog`/`AdminSelect`/`Button`/`PiDeleteDialog`                                                                                                                                                                                                    |
| C6 | `Markdown.tsx:51-75`（taskComponents）    | `PiNoteEditor.tsx` 内或新 `PiMarkdownWithTasks.tsx` | 预览态任务勾选：基于项目 `AdminMarkdownPreview` 加 `onToggleTask` prop（透传 remark-gfm 任务 li 的 line position），或新建薄封装；点击 [ ] 调 `toggleTaskLine` 覆盖 content 并触发保存。**必须安全渲染**（skipHtml）                                                                                                                                                                                                                                                         |
| C7 | 全页                                      | i18n                                             | talorys 硬编码英文（Notes / Search notes / Write / Preview / Focus mode / Add todo / Saved / Unsaved / Couldn't save / Title / Start writing… / No matches / No notes yet / Select a note / Projects 等 ≈35 条）全部进 `pi.notes` 双语键；zh-CN/en 各 +≈35 键，`{{}}` 双花括号占位；删掉不再引用的 `append*` 键（若前端移除追加弹窗）                                                                                                                                      |

### 数据完整性/异常风险核准

| 风险ID | 触发条件                    | 量化影响                                           | 处置                                                                  |
| ---- | ----------------------- | ---------------------------------------------- | ------------------------------------------------------------------- |
| N1   | 自动保存快速连发（用户连续输入）        | 每次 dirty 变化重置 timer；离线时 failure 退避 1s→2s→…→60s | C4 照 talorys `autosaveDelay`，离开 flush pending                       |
| N2   | 覆盖写入 vs 并发编辑            | 后写覆盖先写（talorys 同款，无乐观锁）                        | 明确接受 talorys 行为，不自行加锁（用户禁自由发挥）                                      |
| N3   | 删除 project 后 note 仍引用   | 幽灵 project id                                  | B4 删除时置空引用（`UPDATE pi_note SET project_key='' WHERE project_key=?`） |
| N4   | 编辑态切换笔记未保存              | 丢失输入                                           | C4 离开 flush（talorys §178-191 范式）                                    |
| N5   | FTS 搜索乱序响应              | 旧响应覆盖新结果                                       | 保留现有 `searchAbort` 机制（PiNotesTab.tsx:205-230）                       |
| N6   | 覆盖 content > 100,000    | 400                                            | A2 overwriteNote 库内判新值长度（照 `updateNote` too_long 范式）                |
| N7   | `pi_note` 上限 600 / 上限截断 | 计数虚高                                           | 现有 `limit=200` 保留                                                   |

### 影响面

- 改动文件：约 22 个（后端 8 + 前端 6 + i18n 2 + 迁移 1 + ADR 1 + 测试 3 + 文档 1）。
- 被牵连：notes 路由页 `src/pages/[adminPath]/pi/notes/index.astro`（组件无参，不改）；`AdminMarkdownPreview`（C6 加 prop，其它调用方不传则行为不变）。
- API 规范真源：`OpenApiDocument.ts` 当前工作树不存在（agent 核实），notes/projects 为 admin ajax 自成一体，按既有惯例不进 OpenAPI/API Explorer（skill `api-explorer-endpoint` 只覆盖 `/api/AppBookRequest/*` 与 `/api/app/*`）；plan 不改契约层。
- D1 查询：新增 1 张表 + 1 索引；删除 project 的 `UPDATE pi_note SET project_key=''` 需只读探针记 `EXPLAIN QUERY PLAN`（`pi_note_owner` 左前缀 `(owner_user_id, project_key, ...)`，新 UPDATE 无索引命中 project_key 单列时需评估，必要时补索引）。

### i18n 更改

- `pi.notes` 段（zh-CN.ts:3010，现 16 键）净增 ≈35 键（`write` / `preview` / `focusMode` / `addTodo` / `saving` / `unsaved` / `saveFailed` / `minRead` / `words` / `edited` / `noMatches` / `noMatchesDesc` / `noNotes` / `noNotesDesc` / `selectNote` / `selectNoteDesc` / `title` / `emptyNote` / `projects` / `manageProjects` / `newProject` / `projectName` / `noProjects` / `deleteProject` / `deleteProjectMessage` / `projectStatus.active|paused|completed|archived` 等），en.ts 对应。
- 占位符 `{{title}}` / `{{name}}` 双花括号（项目已踩单花括号坑）。
- 移除不再引用的 `pi.notes.append` / `appendPlaceholder` / `rename`（若 C3 内联后删追加/改名弹窗）。

### 上游隔离

- Pi 自有文件（`src/server/pi/`、`src/components/admin/pi/`、`src/shared/Pi.ts`、`migrations/0203+`、ADR 0077+）可整文件写。
- 上游文件（`Constants.ts`、`rbac/seed.ts`、i18n、`StringUtils.ts`、`RbacPermissionDocs.ts`）只行级插入。


- 架构决策：**先落 ADR-0085 再写迁移注释 `ADR-0085`**（`check-adr.ts:95-110` 要求编号文件先存在，否则 ADR-003 失败）。

### 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行跑 `yarn test` / `typecheck` / 构建 / dev server。
- [ ] 写出 worker 测试（A5 覆盖写入 + B12 projects CRUD）
- [ ] 写出 unit 测试（B13 schema 边界）
- [ ] 只读探针：`EXPLAIN QUERY PLAN` 记入 plan（删除 project 的 UPDATE + 列表 SELECT）
- [ ] 真机验证（用户启动 dev 后）：左栏防抖/任务徽章/两栏切换、右栏 Write/Preview/自动保存/Cmd+S、ProjectsDialog 四态、覆盖写入落库
- [ ] i18n 双向核对 `pi.notes` 键数一致

### 完成记录（做完后补，必须绑定真实证据）

- **证据**：本 plan 对应的提交 `feat(pi): Pi 笔记页 1:1 复刻 talorys 编辑器…（ADR-0085）`（23 文件 +1876/-367：14 改 + 9 新增 ADR-0085、本 plan、迁移 0210、PiWriterEditor / PiNoteEditor / PiProjectsDialog / PiMarkdownWithTasks、ajax/pi/projects/{index,[id]}；`git show --stat` 可核，精确 hash 以 `git log --oneline -1` 为准）。提交前 `git diff --check` 无输出、行尾噪音审计无命中；仅 `.workbuddy/memory/MEMORY.md` 按惯例排除在提交外。
- **静态验证（本轮实跑输出）**：
  - `tsc --noEmit` → EXIT 0，0 error（上一轮被 429 截断的 typecheck 已补跑确认）。
  - `yarn i18n:check` → 3240/3240 通过（工单 06 已跑）。
  - `yarn adr:check` → OK: 85 ADR files, 85 unique numbers, 902 production files scanned（ADR-0085 编号解析通过）。
  - `yarn migrations:check` → OK: 206 migration files — contiguous from 0108 to 0210（0210 连续性通过）。
  - `yarn rbac:check` → 通过：80 个码，seed、迁移、说明都齐（projects 两码三镜像一致）。
  - 只读探针 `EXPLAIN QUERY PLAN`（`node:sqlite` 内存库，应用 0204+0210 索引）：listProjects 走 `pi_note_project_owner (owner_user_id=?)` + `TEMP B-TREE FOR ORDER BY name`；getProject/deleteProject 走 `sqlite_autoindex (id=?)`；删除置空 `UPDATE pi_note SET project_key=''` 走 `pi_note_owner (owner_user_id=? AND project_key=?)`；listNotes 按 project 过滤同走 `pi_note_owner`——全部索引命中，无全表扫描。
- **双轴 code-review（Standards + Spec）**：已跑，抓 25 条逐项修复（2 功能 bug：自动保存回写覆盖飞行中输入、deleted ref 在取消确认框误置位；9 处硬违规：原生 input/button→项目组件、空 catch→显式报错等；关键规格偏离 + 测试遗漏 + 类型导入统一）。复核确认所有 catch 块均显式 `showToast`/`setLoadFailed` 报错，无静默吞错。
- **待补（真机端到端，需用户启动 dev）**：左栏防抖/任务徽章/两栏切换、右栏 Write/Preview/自动保存/Cmd+S、ProjectsDialog 四态、覆盖写入落库的实际渲染与交互验证；`yarn test` / `astro check` 全量门禁按项目规则由用户手动触发 `.microfeed-gate-subset` 后补记。

> ⚠️ 状态标 ✅ 已完成前，上面「证据」必须有真实内容。没有证据 = 虚假报备，会被 `/process-log-audit` 抽查打回。

### 待用户确认的关键取舍（审核时请明确）

1. **覆盖语义落地方式**：A1 选「新增 `piNoteOverwriteSchema` + 新 store 函数 + PUT 加 `mode:"overwrite"` 分支」（保留追加兼容）还是「直接改 `updateNote` 为覆盖」（破坏既有调用方与 1 个 worker 用例）。**推荐前者**（不破坏既有）。
2. **projects 权限码**：新增 `content:pi-projects:read|manage` 两条（三镜像 + ADR）还是复用 `content:pi-notes:read|manage`。**推荐前者**（与 talorys 一致 独立资源 + 权限最小粒度）。
3. **A1 的标题兜底**：talorys 空标题存 `"Untitled"`；microfeed 是否沿用「空标题→Untitled」还是拒绝空标题（当前 schema min 1）。**推荐沿用 talorys**（1:1）。
4. **C6 Markdown 任务勾选实现**：给 `AdminMarkdownPreview` 加 `onToggleTask` prop（改动共享组件）还是新建 `PiMarkdownWithTasks.tsx`（不动共享组件）。**推荐新建**（隔离影响面）。
