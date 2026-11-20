# 功能：Pi 任务页已完成任务详情全只读

- **状态**：已完成
- **日期**：2026-11-20

## 落点

- 层级：`src/components/admin/pi/PiTaskTab.tsx`（前端）+ `src/shared/i18n/zh-CN.ts` / `en.ts`（新增两条键）
- 分层约束：纯前端 UI 行为，不改 API、不改 D1、不改权限码；`src/server/` 零改动，符合 AGENTS.md §3。
- 是否新增模块：否。

## 查重与扩展点

- 既有实现：上一轮（同日 plan `2026-11-20-pi-task-local-time-confirm-complete.md`）已把已完成任务编辑器的「状态」下拉改成只读文本、保存时强制 `status:"done"`、`dueAt` 传 `undefined`。本轮把「只读」从状态字段扩展到整个详情弹窗。
- 对应扩展点：无新增页面/权限码/端点/迁移。

## 影响面

- `src/components/admin/pi/PiTaskTab.tsx`：TaskEditor 内新增 `readOnly = task?.status === "done"` 派生布尔，六字段全部 `disabled={readOnly}`（状态字段原本就只读渲染），底部操作条按 `readOnly` 二分。
- `src/shared/i18n/zh-CN.ts` / `en.ts`：新增 `pi.tasks.viewDetail`（任务详情 / Task details）与 `pi.tasks.viewDetailHint`（已完成任务只能查看，不可修改或删除 / Completed tasks are read-only and cannot be edited or deleted.）。
- 不影响 API 规范真源（`src/shared/OpenApiDocument.ts` / `ApiSchemas.ts`），生成产物零改动。

## 上游隔离

- 无 ADR：属既有 ADR-0084 任务页交互的纯前端细化，无架构决策。
- `src/server/pi/store.ts` / `tools.ts` 的改动来自同分支此前在途工作，本轮未触碰。

## 验证

- 门禁未由用户手动触发，未运行 `yarn test` / `check` / 构建 / dev server。
- 自验：`npx tsc --noEmit` 实测 `EXIT=0`（2026-11-20 11:39 后执行）。
- 只读探针：无数据库查询改动，无需 EXPLAIN。

- [x] 只读探针/静态校验数字已记录
- [ ] 测试（纯 UI 禁用态，项目未给该组件挂 vitest；按门禁约定不主动新增运行）

## 完成记录

- 实际改动文件（本轮增量）：
  - `src/components/admin/pi/PiTaskTab.tsx`
  - `src/shared/i18n/zh-CN.ts`
  - `src/shared/i18n/en.ts`
  - `docs/plan/featureList.md`（本表）
  - `docs/plan/2026-11-20-pi-task-detail-readonly.md`（本 plan）
- 证据：`npx tsc --noEmit` → `EXIT=0`（2026-11-20，来自本轮 agent 自验）。
- 结果：已完成任务详情弹窗只可查看，无法修改任何字段，也无法删除。
- 遗留：dev server 未由用户启动，浏览器端到端点击复现待用户下次手动起服后按需验证；逻辑层已由 `readOnly` 单点派生保证一致。
