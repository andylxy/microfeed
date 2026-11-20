# 功能：Pi 任务页已完成行删除按钮（仅超管）

- **状态**：已完成
- **日期**：2026-11-20

## 落点

- 层级：`src/pages/[adminPath]/pi/tasks/index.astro`（服务端算权限）+ `src/components/admin/pi/PiTaskTab.tsx`（前端渲染/确认/DELETE）+ `src/shared/i18n/{zh-CN,en}.ts`（aria 文案键，若缺）。
- 分层约束：权限判定在服务端（astro frontmatter 读 `Astro.locals`），前端只按 prop 决定渲染，符合 AGENTS.md §3「server 算权限、client 只消费」；不新增端点、不改 D1。

## 查重与扩展点

- 既有范式：`announcements` / `app-versions` / `devices` 等 6 个页面用 `hasPermission(locals, MANAGE_CODE)` 算 `canManage` 传 prop，前端据此显隐写按钮。本功能同型，但判据是「超管」而非某个 `:manage` 码。
- 超管判据：`PERMISSION_CODES.WILDCARD`（`*`）。`super_admin` 角色默认只持 `*`（`rbac/seed.ts:203`、`resolve.ts` 头注），editor / readonly 不持。用 `hasPermission(locals, PERMISSION_CODES.WILDCARD)` 即「持通配 = 超管」，与项目一贯口径一致。
- 删除端点：复用既有 `DELETE ajax/pi/tasks/[id]`（守卫码 `content:pi-tasks:manage`，超管经 `*` 放行），不新增端点。
- 已有 `removeTask`（PiTaskTab 内，DELETE + 关编辑器 + 刷新 + toast）可直接复用。

## 影响面

- `src/pages/[adminPath]/pi/tasks/index.astro`：import `hasPermission`、`PERMISSION_CODES`，算 `canDelete` 传给 `<PiTaskTab>`。
- `src/components/admin/pi/PiTaskTab.tsx`：
  - `PiTaskTab` 接 `canDelete?: boolean` prop；
  - 新增 `rowDeleteTask` state + 行尾删除按钮（仅 `canDelete && task.status === "done"` 渲染）+ 独立 `AlertDialog` 确认（复用 `pi.tasks.deleteTitle` / `deleteMessage`）；
  - 确认后调既有 `removeTask`。
- i18n：删除按钮 `aria-label` 复用 `pi.tasks.remove`（已存在），无需新键——实现时确认，若缺再补。

## 上游隔离

- 无 ADR：权限 prop 化是既有范式，无新架构决策。
- 上游文件只插行级改动；不改 `src/server/`、不改 `ext_*`。

## 验证

- 门禁未由用户手动触发，不自行跑 `yarn test` / `check`。
- 自验：`npx tsc --noEmit`；浏览器 E2E 用本地超管账号 `probe-admin@local.test`（持 `*`）复现「已完成行出现删除按钮 → 点确认 → 任务消失」；非超管账号无法本地复现，以服务端判定 + prop 未传（false）保证不渲染。
- [x] tsc 通过
- [x] E2E 复现删除链路

## 完成记录（做完后补，必须绑真实证据）

- 实际改动文件：
  - `src/pages/[adminPath]/pi/tasks/index.astro`（import hasPermission + 算 `canDeleteCompleted` 传 prop）
  - `src/components/admin/pi/PiTaskTab.tsx`（接 `canDeleteCompleted` prop、行尾删除按钮、`rowDeleteTask` 确认框、removeTask 清 state）
  - `docs/plan/featureList.md` + 本文
  - 无 i18n 新键（复用 `pi.tasks.remove` / `deleteTitle` / `deleteMessage` / `common.cancel`）
- 证据：
  - `npx tsc --noEmit` → EXIT=0（2026-11-20）
  - 浏览器 E2E（超管 probe-admin，持 `*`）6 步全过：登录 → 任务页 → 新建 → 完成确认 → 切已完成 → 行尾出现删除按钮 → 点确认 → 任务消失。截图 `.agent-tmp/pi-task-row-delete/0{1,2,3}-*.png`
  - 只读探针：`ext_role_permissions` 中 `probe-admin@local.test` 有 `code='*'` 行、editor `test@qq.com` 无 → `hasPermission(locals, WILDCARD)` 对非超管返回 false → prop 不传（默认 false）→ 按钮不渲染
- 结果：已完成任务行尾删除按钮仅超管可见可用，非超管不渲染；DELETE 仍走 `content:pi-tasks:manage` 守卫端点，服务端二次鉴权。
- 遗留：非超管 UI 实录未做（editor 口令未知，未改库重置）；以服务端通配判定 + prop 默认 false + `canDeleteCompleted && task.status==="done"` 条件渲染三层保证不可见。
