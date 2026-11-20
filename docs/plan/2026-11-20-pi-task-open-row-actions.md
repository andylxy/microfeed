# 功能：Pi 任务页未完成行修改/完成/删除三按钮

- **状态**：已完成
- **日期**：2026-11-20

## 落点

- 层级：`src/components/admin/pi/PiTaskTab.tsx`（行尾按钮 + 复用既有确认弹窗）+ `src/pages/[adminPath]/pi/tasks/index.astro`（prop 更名）。
- 分层约束：纯前端显隐与既有端点复用；删除仍走 `DELETE ajax/pi/tasks/[id]`（`:manage` 守卫），完成走 `PUT {status:"done"}`（既有 `applyStatus`）。不新增端点、不改 D1。

## 查重与扩展点

- 既有实现：`PiTaskTab` 已有 `confirmTask`（完成确认弹窗）、`rowDeleteTask`（删除确认弹窗）、`setEditing`（详情编辑器）、`applyStatus`（写状态）。本轮只是把这些既有动作挂到未完成行尾的三个按钮上。
- 行首圆圈（未完成）原本就是「完成」入口（弹确认）；本轮在行尾再加一个显式「完成」按钮，走同一 `setConfirmTask`，动作一致。
- 删除权限沿用上一轮超管判定 `hasPermission(locals, PERMISSION_CODES.WILDCARD)`；prop 由 `canDeleteCompleted` 更名 `canDeleteTask`（作用域从已完成行扩到全部行）。

## 影响面

- `src/pages/[adminPath]/pi/tasks/index.astro`：prop 改名 `canDeleteTask`。
- `src/components/admin/pi/PiTaskTab.tsx`：
  - prop `canDeleteCompleted` → `canDeleteTask`；
  - `renderTask` 未完成行尾加三个 icon-sm 按钮：删除（Trash2，仅 `canDeleteTask`）、完成（Check，`setConfirmTask`）、修改（Pencil，`setEditing`）；已完成行保留原删除按钮；
  - 图标 import 加 `Check`、`Pencil`。
- 无新增 i18n 键：aria 复用 `pi.tasks.edit`（编辑任务）/ `pi.tasks.complete`（完成）/ `pi.tasks.remove`（删除）。

## 上游隔离

- 无 ADR：交互细化，无架构决策。上游文件只插行级改动。

## 验证

- 门禁未由用户手动触发，不自行跑 `yarn test` / `check`。
- 自验：`npx tsc --noEmit`；浏览器 E2E（超管 probe-admin）复现未完成行三按钮 → 修改开编辑器、完成弹确认后进已完成、删除弹确认后任务消失。
- [x] tsc 通过
- [x] E2E 三按钮链路

## 完成记录（做完后补，必须绑真实证据）

- 实际改动文件：
  - `src/pages/[adminPath]/pi/tasks/index.astro`（prop `canDeleteCompleted` → `canDeleteTask`）
  - `src/components/admin/pi/PiTaskTab.tsx`（prop 更名 + 未完成行尾加修改/完成/删除三按钮、import 加 `Check`/`Pencil`）
  - `docs/plan/featureList.md` + 本文
  - 无新增 i18n 键（复用 `pi.tasks.edit`/`complete`/`remove`）
- 证据：
  - `npx tsc --noEmit` → EXIT=0（2026-11-20 12:37）
  - 浏览器 E2E（超管 probe-admin，持 `*`）11 步全过：未完成行尾出现修改/完成/删除三按钮 → 修改打开可编辑详情（标题非 disabled + 有保存）→ 完成弹确认后任务进已完成 → 第二条删除弹确认后消失 → 测试数据清理。截图 `.agent-tmp/pi-task-open-actions/0{1..6}-*.png`
- 结果：今天/即将进行页签的未完成行尾有三个按钮——修改开详情编辑器、完成走确认弹窗标 done、删除（仅超管）走删除确认；已完成行删除入口保留。
- 遗留：非超管 UI 实录未做（editor 口令未知，未改库）；删除按钮可见性由服务端通配判定 + `canDeleteTask` prop 默认 false 保证，修改/完成对所有能进此页的人可用（与既有行首圆圈、详情编辑权限一致）。
