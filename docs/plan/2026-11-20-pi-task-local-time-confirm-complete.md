# 功能：Pi 任务页本地时间 / 完成确认 / 页签文案三项优化

- **状态**：已完成
- **日期**：2026-11-20

### 落点
- 层级：`src/components/admin/pi/PiTaskTab.tsx` + `src/shared/i18n/`（两份词条）
- 分层约束：只有前端组件与文案；后端 API、schema、D1 数据一律不改（用户明确「不要再修改数据内容」——新建任务的自动截止除外，存量任务不回填）。
- 是否新增模块：否。

### 需求与决策（两轮用户拍板）
1. 三个页签的任务行都要显示日期时间，与「今天」一致；「今天」与「即将进行」新建任务统一补**本地时间今天 23:59:59**（存库时转 UTC 串）。
2. 点击行首圆圈不直接写库，先弹确认框；已完成任务不能退回待办，点击只打开详情。
3. 页签文案「即将」→「即将进行」。
4. 冲突确认：两个页签都填今天 23:59:59 后，新任务按「添加时所在页签」固定分组（浏览器 localStorage 记标记，不写库、不动存量数据），而非按截止日期重新归组。

### 影响面
- 时间口径：`formatDue` 改为 UTC 串→本地 `YYYY-MM-DD HH:MM`；`localTodayEndDb()` 本地今天 23:59:59→UTC 串；`toDateTimeLocal` / `fromDateTimeLocal` 双向本地化；过期判断改时间戳比较；弃用 3 个 UTC 旧 helper。编辑器「截止时间 (UTC)」改「截止时间（本地时间）」。
- 分组：`addedTab` 标记（key `pi.tasks.addedTab`）在 hydration 后读入；新建任务写入标记；无标记的历史任务仍按截止日期归组。
- 完成交互：行首圆圈对于未完成任务改为「打开 AlertDialog 确认」，确认后才 PUT `status:"done"`；已完成任务改静态 `CheckCircle2` span（无按钮），点击标题打开详情；编辑器中已完成任务的「状态」改为只读文本，保存时强制 `status:"done"`，无法退回待办。
- 上一轮「撤销 toast」随本需求移除（`toggleStatus` / `markedTodo` 删除）；`ToastUtils.action` 通用能力保留但当前无调用方。
- i18n：`pi.ui.filterUpcoming` 中「即将」→「即将进行」；`pi.tasks` 增 `completeTitle` / `completeMessage`（`{{title}}` 双花括号）/ `localTime`，删 `markedTodo`；中英各 4 键对齐。

### 完成记录
- 改动文件：`src/components/admin/pi/PiTaskTab.tsx`、`src/shared/i18n/zh-CN.ts`、`src/shared/i18n/en.ts`、`docs/plan/featureList.md` + 本文。
- 证据（Playwright MCP，2026-11-20 11:29，probe-admin 登录态，实例 `ctwh-881019-xyz`）：
  - 页签文案实测「今天 1 / 即将进行 1 / 已完成 2」；
  - 「今天」新建 POST body `{"title":"本地日期-今天","dueAt":"2026-11-20 15:59:59"}`（UTC 15:59:59 = GMT+8 本地 23:59:59），行显示「2026-11-20 23:59」；
  - 「即将进行」新建任务留在该页签（今天计数仍 1、即将 1），行同样显示本地 23:59；
  - 点圆圈弹确认框「完成任务 / 确定完成任务「本地日期-即将」吗？」，点圆圈后网络序列**无 PUT**；取消后面板关闭、任务未变；再点并确认后 PUT 生效、任务进入「已完成」、toast「已标记完成」；
  - 已完成任务行无切换按钮、有静态 check 图标且显示日期；编辑器「状态」为只读「已完成」、0 个状态下拉、标签「截止时间（本地时间）」；保存后 PUT body `status:"done"`、任务仍在已完成；
  - 旧数据（UTC 23:59 存入的任务）显示本地次日 07:59，证明存量数据也按本地时区展示（未改库）；
  - 3 条测试任务全部经 UI 删除，0 console error / 0 warning。
  - `npx tsc --noEmit` EXIT=0；双语键 `completeTitle|completeMessage|localTime|markedDone` zh/en 各 4。
- 遗留：完整门禁按约定留用户手动触发；测试只写未跑。
