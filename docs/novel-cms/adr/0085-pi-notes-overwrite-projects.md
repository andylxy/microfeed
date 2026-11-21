# ADR-0085: Pi 笔记覆盖写入与 projects 资源——1:1 复刻 talorys 编辑器的数据地基

现状：Pi 笔记页（`PiNotesTab.tsx`）是「只读预览 + 追加弹窗」，与 talorys `NotesPage.tsx`（b6c5d3e 2026-11-06）的内联编辑器 + 自动保存差距在两处后端能力：

- `src/server/pi/store.ts:572` 的 `updateNote` 用 `content = content || ? || ?` 追加正文，无法整段覆盖；talorys 的 PATCH 是整段覆盖。
- `pi_note` 只有 `project_key` 自由文本列（`migrations/0204_seed_pi_facts_notes.sql:85`），无独立 projects 资源；talorys 有 `Project`（id/name/description/status 四态）与 `ProjectsDialog`。

只读调查证据（2026-11-21）：

- 覆盖写入只需新增 store 函数与 schema 分支，不动原 `updateNote`（`tests/worker/pi-endpoints-d1.test.ts:153-154` 已锁定追加语义 `"黄芪\n补气"`）。
- 无 projects 表/端点/权限码；`projectKey` 唯一落库断言在 `tests/unit/pi-store.test.ts:329-336`。
- ADR 编号 0001–0084 连续、最大 0084；迁移最大 0209 → 新 ADR-0085 / 迁移 0210。
- `scripts/check-adr.ts:95-110` 扫 `migrations/**/*.sql` 注释里的 `ADR-NNNN`，编号文件必须先存在。
- talorys 删 project 时「notes are kept and simply unassigned」（`NotesPage.tsx:415`）。

- 状态：Accepted（2026-11-21 用户选 B 完整 1:1 + plan 4 项取舍按推荐）
- 关联：ADR-0077（Pi 数据载体）、ADR-0080（物理删）、ADR-0084（相邻 Pi 任务页，互不冲突）
- 依据：`src/shared/Pi.ts:130-139,279-291`、`src/server/pi/store.ts:480-646`、`src/server/pi/handlers.ts:360-435`、`migrations/0204_seed_pi_facts_notes.sql:80-102`、`docs/plan/2026-11-21-pi-notes-talorys-editor-replica.md`

## 决策

### D1 content 覆盖写入（保留追加兼容）
新增 `piNoteOverwriteSchema`（`content` 允许空串 = 清空，0–100000）与 `overwriteNote` store 函数：`UPDATE pi_note SET content = ?, title = ?, project_key = ?, updated_at = ?`，整段覆盖不拼接 separator；库内判新值长度 `length(?) <= 100000` 防超限，返回 `ok / too_long / not_found`。原 `updateNote` 追加语义与 `piNoteUpdateSchema` 保留，供旧调用方与 worker 追加用例使用；`notes/[id].ts` 的 PUT 按 body `mode:"overwrite"` 分派到覆盖 handler。

### D2 projects 资源与四态
新增 `pi_note_project` 表：`id`、`owner_user_id`、`name`、`description`、`status`（active/paused/completed/archived，与 talorys 一致 `PROJECT_STATUSES`）、`created_at`、`updated_at`，索引 `(owner_user_id, id)`。`pi_note.project_key` 存 project id（空串 = No project），不改 `pi_note` 表结构（该列已存在且为 `TEXT NOT NULL DEFAULT ''`）。删除 project 时不删笔记，把引用它的 `pi_note.project_key` 置空，与 talorys 一致「notes are kept and simply unassigned」。

### D3 权限码
新增 `content:pi-projects:read` / `content:pi-projects:manage` 两条，走三镜像：`Constants.ts` PERMISSION_CODES + `rbac/seed.ts` 标记区 + 迁移种子（`ext_permission_nodes` 2 code 叶子挂 `page_pi_notes` 下 + `ext_permissions` 2 条），`RbacPermissionDocs.ts` 补文档。只授 super_admin（走通配 `*`），与 notes 两码分开授权。

### D4 迁移 0210
`migrations/0210_schema_pi_note_project.sql`：建表 + 索引 + 权限码种子，注释带 `ADR-0085`。全部 `INSERT OR IGNORE`（数据迁移可重放，README §4）；建表 `IF NOT EXISTS`。不写 `ALTER pi_note`——`project_key` 已存在，无 schema 变更。

### D5 前端形态（落点记录，实现见 plan）
新 `PiWriterEditor`（镜像高亮 + taskStats/toggleTaskLine + focus mode + 快捷键）、`PiNoteEditor`（Write/Preview + NoteMeta + 自动保存退避 + Cmd+S + 离开 flush）、`PiProjectsDialog`（四态 + 删除确认）、`PiMarkdownWithTasks`（任务勾选，不动共享 `AdminMarkdownPreview`）；左栏改 200ms 防抖 + 任务徽章 + 扁平列表。全部使用项目组件风格，不引入 talorys 专有 UI 原语。
