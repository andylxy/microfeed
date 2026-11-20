# 功能：Pi 任务切换状态加「撤销」toast（方案 B）

> **后续变更（2026-11-20 11:17）**：用户新需求要求「已完成不可退回待办 + 点圆圈先确认」，与本方案的撤销动作冲突。撤销 toast 及 `markedTodo` 已移除；`toggleStatus` 改为确认后单向写 `done`。本文件保留为决策历史，现行实现见 `2026-11-20-pi-task-local-time-confirm-complete.md`。

- **状态**：已完成
- **日期**：2026-11-20

### 落点
- 层级：`src/client/ToastUtils.ts` + `src/components/admin/pi/PiTaskTab.tsx` + `src/shared/i18n/`（两份词条）
- 分层约束：ToastUtils 在 `src/client`（浏览器层）；PiTaskTab 是 admin 前端组件；i18n 在 `src/shared`。不碰 `src/server`、不加端点、不改库。
- 是否新增模块：否（既有文件内改）。

### 查重与扩展点
- 背景：用户报「任务添加后马上变完成」，排查结论为行首圆圈被误触（见 bugsList 2026-11-20 分析行）；给出 A 保持 / B 撤销 toast / C 确认弹窗三案，用户拍板选 B。
- 既有扩展点：`showToast` 封装 sonner，本就支持 `action` 选项，只补参数透传；`common.undo` 键在订阅弹窗命名空间已存在但 `common` 下缺失。

### 影响面
- `src/client/ToastUtils.ts`：`showToast` 增第 4 参 `action?: {label, onClick}`，向后兼容（grep 确认 0 个既有调用传第 4 参）。
- `src/components/admin/pi/PiTaskTab.tsx`：`toggleStatus` 拆为 `applyStatus`（写状态 + pending + load）+ toggle 后弹 toast；成功弹「已标记完成 / 已退回待办 · 撤销」，点撤销反向写回。
- `src/shared/i18n/zh-CN.ts` / `en.ts`：`common` 补 `retry`、`undo` 两键（`common.retry` 是既有坏键——PiTaskTab loadFailed 重试按钮一直在用但命名空间缺失）；`pi.tasks` 补 `markedDone`、`markedTodo`。
- 附带修复：`pi.tasks.deleteMessage` / `pi.tasks.overdue` 单花括号 `{title}`/`{date}` → 双花括号（zh/en 各 2 键，共 4 处），删除弹窗标题从此正常替换。

### 完成记录（做完后补，必须绑真实证据）
- 实际改动文件：`src/client/ToastUtils.ts`、`src/components/admin/pi/PiTaskTab.tsx`、`src/shared/i18n/zh-CN.ts`、`src/shared/i18n/en.ts`、`docs/plan/featureList.md`、`docs/bugs/bugsList.md` + 本文。
- 证据（Playwright MCP 实测，2026-11-20 10:44，实例 `ctwh-881019-xyz`，probe-admin 登录态）：
  - 建任务「undo-e2e」→ 点行首圆圈：`aria-label` 完成→toast 文本「已标记完成撤销」（toast 正文「已标记完成」+ 按钮「撤销」，i18n 正确替换）；
  - 点「撤销」→ 1.8s 后行 `aria-label` 回到「完成」（任务回到待办，反向 PUT 生效）；
  - 删除弹窗实测文案「确定删除「undo-e2e」吗？删除后无法恢复。」（`{{title}}` 替换生效）→ 确认删除 → toast「已删除」、行消失；
  - console 0 error / 0 warning。
  - `npx tsc --noEmit` EXIT=0；双语键 grep：`markedDone|markedTodo` zh/en 各 2。
- 结果：误触圆圈后 6 秒内可一次点击撤销；`common.retry` 坏键修复顺带生效（loadFailed 重试按钮文案正常）。
- 遗留：完整门禁按约定留用户手动触发；测试只写未跑。
