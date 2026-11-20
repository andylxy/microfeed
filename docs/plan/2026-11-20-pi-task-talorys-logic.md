## 功能：Pi 任务页对齐 talorys 任务管理逻辑

- **状态**：已完成
- **日期**：2026-11-20

### 落点
- 层级：`src/components/`（`PiTaskTab.tsx`）+ `src/shared/i18n/`（两份词条）
- 分层约束：仅前端交互与文案，不碰 `src/server` / `src/pages` / D1；符合 AGENTS.md §3 三分层铁律。
- 是否新增模块：否（在既有 Pi 任务页上改）。

### 查重与扩展点
- 既有实现：`PiTaskTab.tsx` 已完成 talorys 布局与项目组件化（见 `2026-11-20-pi-task-talorys-layout.md`）；本次只补「任务管理逻辑」这一层。
- 参考真源：`D:/git/AiCode/talorys/apps/web/src/pages/TasksPage.tsx`（`useTasks` / `useApiMutation` / `submitQuick` / `TaskEditor`）。
- 对应扩展点：无（不加页面、不加权限码、不加端点、不加迁移、不加 ADR）。
- 既有端点已具备能力：`listPiTasksHandler` 支持 `status=open|done` 与 `limit`（上限 200）；`createTask` 后端硬编码 `status: "todo"`。

### 影响面
- `src/components/admin/pi/PiTaskTab.tsx`：改造 `load` / `createTask` / `toggleStatus` / `removeTask` / `TaskEditor`。
- `src/shared/i18n/en.ts`、`zh-CN.ts`：新增 `pi.tasks.added`、`pi.tasks.loadFailed`。
- 不改后端、不改 schema、不改测试。

### 对齐 talorys 的差异（本次实际改动）

| # | talorys 逻辑 | 改前（microfeed） | 改后 |
|---|---|---|---|
| 1 | `useTasks` 分两路拉 open + completed，避免已完成历史挤掉未完成 | 单次 `fetch` 全量（默认 limit 50） | `Promise.all` 并发 GET `?status=open&limit=200` 与 `?status=done&limit=200`，合并后前端三态分组 |
| 2 | `useApiMutation` 统一 pending + 成功/失败 toast | 裸 fetch，无 pending，失败只 toast | create/toggle/save/remove 各带 pending（按钮 `disabled` + `LoaderCircleIcon` spin），create/save/delete 成功 toast |
| 3 | toggle pending 隔离 | 无 | `togglingId` 按任务 id 隔离，pending 时仅该行圆圈转 spin |
| 4 | `ErrorNotice` + refetch | 加载失败只 toast，空态照常显示 | `loadFailed` 状态 → `EmptyState`（`CircleAlert`）+ 重试按钮 |
| 5 | `TaskEditor` 内部持有 `confirmDelete` + `ConfirmDialog` | 确认对话框在父组件，editor 用 `onRequestDelete` 回调 | 确认对话框移入 editor，签名改 `onRemove(task)`；editor 内 `saving`/`removing` 隔离 |

**未照搬项（有意为之）**：
- talorys 用用户时区（`useTimezone` / `endOfLocalDay` / `localInputToIso`）；本项目无 timezone 基础设施、后端 dueAt 存 UTC 串，继续用 UTC，避免引入跨层改动。
- talorys 输入框 `maxLength=300`；后端 `piTaskCreateSchema` 限 200，保持 200 不改 schema。
- talorys 依赖 `@tanstack/react-query`；本项目只有 `@tanstack/react-table`，用组件内 `useState` pending 复刻等价语义，不引入新依赖。

### 上游隔离
- 新逻辑在既有文件内改写，未新增模块、未改上游共享文件。
- 架构决策：复用 ADR-0084 的三态状态与四档优先级，无新决策。

### 验证
- 自验用 Playwright 真浏览器（登录态），产物不入库、用完即删。
- [x] typecheck 只读探针：`npx tsc --noEmit` EXIT=0
- [x] 浏览器实测：分路加载 2 个 GET、pending 按钮 disabled、成功 toast、任务落到「今天」、删除确认内置闭环

### 完成记录（做完后补，必须绑真实证据）
- 实际改动文件：`src/components/admin/pi/PiTaskTab.tsx`、`src/shared/i18n/en.ts`、`src/shared/i18n/zh-CN.ts`、`docs/plan/featureList.md` + 本文。
- 证据：
  - Playwright 登录态实测（2026-11-20 09:xx，实例 `ctwh-881019-xyz`）：
    - 加载请求：`GET ?status=open&limit=200`、`GET ?status=done&limit=200`（分路命中）。
    - 创建中：submit 按钮 `disabled=true`；创建后 `任务已添加` toast 出现、任务出现在「今天」tab（0→1）。
    - 删除：editor 打开 → alertdialog 确认 → 任务消失 + `已删除` toast，0 pageerror。
    - 干净 context 复验：0 console error、0 pageerror、0 4xx。
  - `npx tsc --noEmit` EXIT=0；`git diff HEAD --check` clean。
  - 中英 `pi.tasks` 各新增 2 键（`added` / `loadFailed`），grep 计数各 2/2。
- 结果：任务页任务管理逻辑与 talorys 对齐，创建/切换/编辑/删除均有 pending 防重复与结果反馈；布局与项目组件风格保持不变。
- 遗留：完整门禁按约定留用户手动触发；未跑测试（测试只写不跑）。
