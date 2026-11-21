# ADR-0086: Pi 笔记标签——全局 settings 字典 + ext1 引用 + 复用 AdminMarkdownEditor

现状：Pi 笔记（`pi_note`）只有 `title` / `content` / `project_key`，无属性标签。用户要求给笔记加**多标签**标记属性，标签在后台设置页动态管理，编辑器从自研 `PiWriterEditor` 换成项目全功能 `AdminMarkdownEditor`。

只读调查证据（2026-11-21）：

- `pi_note` 建表即预留扩展列 `ext1`..`ext10`（`migrations/0204_seed_pi_facts_notes.sql:90-99`），标签引用可复用 `ext1`，**无需新表/新列/新迁移**。
- `settings` 表是 `category → data(JSON)` 单行 KV（`migrations/0001_initial.sql:29`），读写自由函数 `readSettingsCategory` / `writeSettingsCategory` 已有（`src/server/feed/settings-store.ts`）。
- 设置页守卫 = `CONTENT_SETTINGS_MANAGE`（`src/pages/[adminPath]/settings/index.astro:16`），非 notes 码。
- 项目已有全功能 `AdminMarkdownEditor`（`EditorFormatToolbar` 工具栏 + 标注标记 + `AdminCodeEditor` 高亮源码框 + 预览开关），被 8 处复用；`PiWriterEditor` 仅 `PiNoteEditor` 用其组件本体，`taskStats` / `toggleTaskLine` 另被 `PiNotesTab` 引用。
- 用户拍板：标签字典**全局共享**（所有人看到同一份），接受偏离 Pi owner 隔离。

- 状态：Accepted（2026-11-21 用户拍板 4 项取舍全按推荐 + 字典全局共享）
- 关联：ADR-0077（Pi 数据载体）、ADR-0085（相邻笔记编辑器，互不冲突）
- 依据：`migrations/0204_seed_pi_facts_notes.sql:80-102`、`src/server/feed/settings-store.ts`、`src/components/admin/shared/AdminMarkdownEditor/index.tsx`、`docs/plan/2026-11-21-pi-notes-tags-markdown-editor.md`

## 决策

### D1 标签字典存全局 settings（偏离 owner 隔离，用户明确接受）
字典存 `settings` 表 `category = "pi_note_tags"`，`data` = JSON `PiNoteTag[]`（`{id, name, color?}`，上限 50，name 1–30 字符，color 可选）。**全站单份、跨用户共享**——所有用户看到同一套标签。这是对 Pi「全系按 `owner_user_id` 隔离」铁律的**显式偏离**，用户拍板接受（「所有人看到标签都是同一份」）。笔记**引用**了哪些标签仍随笔记行按 owner 隔离（A 给自己笔记贴的标签不影响 B 的笔记）。

### D2 笔记引用存 ext1（无需新表）
`pi_note.ext1` 存 JSON `string[]`（标签 id，上限 10/篇，去重）。读写时 JSON 解析/序列化；缺列值/坏 JSON 一律回落 `[]`。不改 `pi_note` 表结构。标签按 **id** 引用（非 name），字典改名后所有笔记自动跟随新名。

### D3 权限码：字典走 settings 码，笔记打标走 notes 码
不新增权限码、无迁移。**标签字典端点**（`GET/PUT /admin/ajax/pi/note-tags`）两端都守卫 `CONTENT_SETTINGS_MANAGE`——全仓**不存在** `CONTENT_SETTINGS_READ`（设置页本身也只用 manage 码，见 `src/shared/Constants.ts`），D5 又禁新增码，故读写同用一个码：能进设置页才能看/改全局字典。无该码的 Pi 用户读字典得空列表（端点 403，前端静默空候选），但 own 笔记上已贴的标签 id 仍随 note 正常读写。**笔记打标**（`createNote` / `updateNote` / `overwriteNote` 的 `tags` 字段）沿用既有 `CONTENT_PI_NOTES_MANAGE`——那是笔记自身的写操作。用户原拍板「复用 notes 码」经复核会越权（能管笔记、无权进设置页的用户可改全局字典），故纠正为字典走 settings 码。

### D4 编辑器复用 AdminMarkdownEditor，保留 Write/Preview 分段
`PiNoteEditor` 内容区编辑态换 `AdminMarkdownEditor`（源码框，`defaultPreview=false`、隐藏其内置预览开关），预览态沿用 `PiMarkdownWithTasks`（任务勾选）。保留 talorys Write/Preview 分段交互，不动共享组件。`PiWriterEditor` 组件本体删除（换掉后无引用），`taskStats` / `toggleTaskLine` 迁到 `piFormat.ts` 供 `PiNoteEditor` + `PiNotesTab` 继续使用。

### D5 无迁移
字典在 `settings`（已有表）、引用在 `ext1`（已有列）、无新权限码 → **零迁移**。ADR-0086 仅供追溯，不被 `scripts/check-adr.ts` 扫描（该脚本只扫 `migrations/**/*.sql` 注释）。
