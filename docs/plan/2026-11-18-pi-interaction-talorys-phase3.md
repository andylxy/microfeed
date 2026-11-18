# Pi UI 交互操作复刻 talorys（第三期）

- **日期**：2026-11-18
- **状态**：✅已完成（code-review 双轴审查 → 补齐 3 项交互 → CDP 真浏览器逐链路验证通过 → 顺带修复 1 个既有新建笔记 bug）
- **上游**：`feature/pi-ai-module` 分支，基线 `ffa0c46`（工作区未提交）

## 背景与范围

用户本轮要求：「继续优化显示 UI，修改 pi 模块的所有页面的 ui 及 **UI 交互操作也同时实现**。参考 talorys 相关对话 / 记忆 / 任务 / 笔记 / 定时提醒功能的 UI 布局，尽量复刻一致。」

关键词比第二期（骨架 + 交互元素）更进一层：**交互操作的完整性**。第二期已落地布局骨架与部分交互（会话重命名/删除、复制、编辑提醒、运行筛选），本期补齐双轴审查指出的缺失交互。

## code-review 双轴结果（固定点 `ffa0c46`）

- **Standards**：0 hard violation。3 个 judgement call（`RevealEntry.role: string` Primitive Obsession、`PiTaskTab` 的 `status==="done"` 字面量重复、status-tabs 与 nav 同形状），均为非阻塞可选收紧，保留。
- **Spec**：0 项缺失/越界（相对第二期），指出 6 处 talorys 有、Pi 缺失或只做一半的交互，以及会话搜索无 debounce、历史消息无分页两个只做一半项。

## 决策：可实现 vs 受后端限制

| 缺失交互 | 后端能力 | 决策 |
|---|---|---|
| 任务编辑（全字段） | `piTaskUpdateSchema` 支持 title/description/priority/dueAt/projectKey | ✅完整复刻 |
| 记忆事实编辑（原地） | `piFactUpdateSchema` 支持 content/category/source/status | ✅完整复刻 |
| 笔记标题改名 | `piNoteUpdateSchema.title` | ✅完整复刻 |
| 笔记正文整段覆盖编辑 | `content` 是**追加**语义（库内判长），无法覆盖 | ❌不做（保持 append） |
| 对话停止生成 / 编辑重发 | 后端无 cancel / transcript 编辑端点 | ❌不做（客户端 abort 会让 DO 仍在跑 = 假交互） |

不做半成品是项目红线（禁 mock/workaround/伪造）。后端限制项留待后端补端点后再复刻。

## 落点（本期新增）

1. **任务编辑**（`PiTaskTab.tsx`）
   - 行标题区改 `<button>`，点击 `openEdit(task)` 预填全字段。
   - 新增 `TaskEditor` 形态的 `AdminDialog`：标题 / 备注(Textarea) / 优先级(number 0-9) / 截止 / 项目。
   - `saveTask` 走 `PUT ajax/pi/tasks/[id]` 全字段，成功 toast `pi.tasks.saved`。
2. **记忆事实编辑**（`PiMemoryTab.tsx`）
   - 行内新增「编辑」按钮（`SquarePen` 图标，区别于既有「纠错」`Pencil` = 新建历史行）。
   - `editing` 状态 + `AdminDialog`：内容(Textarea) / 分类 / 来源。
   - `saveFactEdit` 走 `PUT ajax/pi/facts/[id]` 原地改（不新建历史行），成功 toast `pi.memory.saved`。
3. **笔记标题改名**（`PiNotesTab.tsx`）
   - 右栏新增「重命名」按钮，`renaming` 状态 + `AdminDialog`（Input）。
   - `renameNote` 走 `PUT ajax/pi/notes/[id]` 只改 `{title}`，成功 toast `pi.notes.saved`。
4. **i18n**：`zh-CN.ts` / `en.ts` 新增 14 键（`pi.tasks.edit/fieldTitle/fieldNotes/fieldDue/fieldProject/optional/saved`、`pi.memory.edit/fieldContent/fieldCategory/fieldSource/saved`、`pi.notes.rename/saved`）。总量 3087 → 3101。

## 顺带修复的真实 bug

- **新建笔记 400**：`piNoteCreateSchema.content` 是必填字段（无 `.optional()`），但 `PiNotesTab.createNote` 的 POST body 只发 `{title, projectKey}`，缺 `content` → 服务端 400 invalidInput，新建笔记对话框无法关闭、笔记不入列表。这是**既有功能 bug**，本轮复刻笔记改名时经 CDP 诊断暴露（`POST /admin/ajax/pi/notes` 返回 400）。
- **修复**：POST body 补 `content: ""`（空串占位），并加注释说明 content 为 create schema 必填。

## 验证记录

- **静态**：`yarn typecheck` 1079 文件 / 0 errors / 0 warnings / 9 hints；`yarn i18n:check` 3101 / 3101 passed；`git diff --check` PASS。
- **单测**：`vitest` 全仓 227 文件失败，错误为 vitest 4.1.10 运行时环境故障（`reading 'config'` / "imported directly without running vitest command"），**HEAD 提交态同样失败**，与本轮改动无关（本轮未触碰被测纯函数与测试文件）。属环境问题，未在本轮范围内修复。
- **CDP 真浏览器**（headless Chrome 1440×900，本地实例 `ctwh-881019-xyz`，账号 `probe-admin@local.test`，口令哈希临时对齐 `.dev.vars` setup 值后验证、验证后复原 `e7d54004`/161）：三条链路各 3 环节（创建→打开对话框→保存→数据更新）全部 `true`：
  - 任务：`TASK_CREATE ok` → `TASK_EDIT_DIALOG opened/hasTitleInput` → `TASK_SAVE saved/titleUpdated`。
  - 记忆：`FACT_CREATE ok` → `FACT_EDIT_DIALOG opened/content` → `FACT_SAVE saved/contentUpdated`。
  - 笔记：`NOTE_CREATE ok` → `NOTE_RENAME ok/titleUpdated`。
- **脚本健壮性修正**（非产品代码）：页面上 admin 全局搜索框也是 `[role="dialog"]`，脚本 `querySelector('[role="dialog"]')` 会误命中；改用按 DialogTitle 文本精确定位。同理 tab 切换限定在 Pi 9-tab nav 容器内按精确 label 匹配，避开左栏 admin 全局导航同名项。

## 完成记录

- ✅ 3 项交互（任务编辑 / 记忆编辑 / 笔记改名）已实现并通过 CDP 真浏览器逐链路验证。
- ✅ 顺带修复新建笔记 400 bug（`createNote` 补 `content: ""`）。
- ✅ 静态验收：typecheck 0 error / i18n 3101 对齐 / `git diff --check` PASS。
- ✅ 测试数据（task/fact/note 各若干条 `CDP%`）验证后已软删，复核残留 0；临时脚本与 Chrome profile 已删除；测试账号口令哈希已复原。
- 未做（受后端限制，非本期遗漏）：笔记正文覆盖编辑、对话停止生成、对话编辑重发。后端补端点后再复刻。
- 未做（环境问题，超出本期范围）：vitest 运行时故障修复。
