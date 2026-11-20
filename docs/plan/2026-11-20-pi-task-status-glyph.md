# 功能：Pi 任务页行首控件改纯状态角标

- **状态**：已完成
- **日期**：2026-11-20

## 落点

- 层级：`src/components/admin/pi/PiTaskTab.tsx`（renderTask 行首 + 新增 `StatusGlyph` 组件）。
- 分层约束：纯前端展示改动，不碰端点、不碰 D1、不加权限码。

## 查重与扩展点

- 既有实现：未完成行行首原本是一个 `Button` 圆圈（Circle/CircleDot + LoaderCircleIcon），`onClick={() => setConfirmTask(task)}` 弹确认完成；已完成行行首是静态 CheckCircle2 span。
- 本轮：把两种行首统一为一个 `StatusGlyph` 纯展示组件（`role="img"` + 状态 aria-label，不可点击、无 onClick），取消未完成圆圈的完成功能；完成动作唯一入口收敛到上一轮加的行尾「完成」按钮（`setConfirmTask`）。

## 影响面

- `src/components/admin/pi/PiTaskTab.tsx`：
  - `renderTask` 行首由三态 Button/span 二分改为单个 `<StatusGlyph task={task} />`；
  - 文件尾新增 `StatusGlyph` 组件（done=CheckCircle2 primary / in_progress=CircleDot / todo=Circle，均 muted，done 用 primary）；
  - 过时注释更正（完成入口从圆圈改行尾按钮）。
- 无新增 i18n 键：角标 aria 复用 `pi.tasks.statusTodo` / `statusInProgress` / `statusDone`（双语均存在）。
- `confirmTask` / `applyStatus` / `togglingId` 仍被行尾「完成」按钮与确认弹窗使用，无死代码。

## 上游隔离

- 无 ADR：展示层交互细化。上游文件只插行级改动。

## 验证

- 门禁未由用户手动触发，不自行跑 `yarn test` / `check`。
- 自验：`npx tsc --noEmit`；浏览器 E2E 复现「行首角标不可点击（点击不弹完成确认）、三态图标正确、行尾完成按钮仍可完成」。
- [x] tsc 通过（`npx tsc --noEmit` EXIT=0）
- [x] E2E 角标不可点 + 完成走行尾按钮（见下）

## 完成记录（做完后补，必须绑真实证据）

- `npx tsc --noEmit` EXIT=0（无类型错误）。
- 浏览器 E2E（headless Chrome + CDP，超管 `probe-admin@local.test` 持 `*`）10 步全过：
  1. 行首角标为纯 span（非 button）— `tag=SPAN`；
  2. 角标带状态 aria-label — `待办`；
  3. 角标 `role=img` — `img`；
  4. 点角标不弹完成确认框（原「点圆圈弹确认」功能已取消）；
  5. 任务未因点角标被完成（status 仍 todo，0 PUT）；
  6. 行尾「完成」按钮仍可标 done（完成入口收敛到行尾按钮）；
  7. 完成后角标转 done 态 — aria `已完成`；
  8. 测试数据清理 ok（库残留 0 条）。
- 结论：行首三态控件已从可点击 Button 二分统一为纯展示 `StatusGlyph`，完成动作唯一入口为行尾「完成」按钮，与需求一致。

## v2 形态迭代：图标版 → 色点 Badge 版（同日 13:53，用户反馈「像单选按钮」）

- 用户反馈：v1 图标版行首角标（`Circle` 空心圆环 / `CircleDot` / `CheckCircle2`）里，未完成的 `Circle` 空心圆环形态接近单选按钮（radio），要求换「一个合适的角标」。
- 改动（仍纯前端，零 i18n 新键）：`StatusGlyph` 由三态描边图标改为**语义色色点 + 状态文字**，复用行尾优先级角标同款 `Badge` 组件（`BadgeTone`）：
  - `STATUS_TONE`：todo=neutral 灰 / in_progress=accent 主色 / done=success 绿；
  - `STATUS_DOT`：色点填充 `bg-muted-foreground` / `bg-primary` / `bg-emerald-500`（与 Badge 文字色一致）；
  - 结构 `<Badge tone><span 色点 aria-hidden/>{label}</Badge>`，仍 `mt-0.5`、不可点击、完成动作仍唯一走行尾「完成」按钮；
  - 移除 `Circle` / `CircleDot` 两个已无引用的图标 import（`CheckCircle2` 空状态图仍用，保留）；
  - 去掉 v1 的 `role="img"`/`aria-label`——`Badge` 不透传这两个 prop，且角标内已含可见状态文字，屏幕阅读器本就能读到，无需重复。
- 验证：`npx tsc --noEmit` EXIT=0；浏览器 E2E（headless Chrome + CDP，超管 probe-admin）9 步全过——角标为 Badge span（`tag=SPAN`/`isButton=false`）、含实心色点、待办文字=待办+灰点 `rgb(102,112,133)`、点角标不弹确认框、完成后文字=已完成+绿点 `oklch(0.696 0.17 162.48)`(emerald)、测试数据清理 ok；console 仅既有主题按钮 hydration 警告（与角标无关，已排除）。
- 结论：行首角标形态从「描边圆圈图标」改为「语义色色点徽章」，彻底摆脱单选按钮观感，状态语义比纯图标更直观（带文字）。

## ⚠️ v2 / v3 迭代未达预期，已回退 v1（同日 14:07）

- v2（色点 Badge 版，13:53）与 v3（纯实心色点版，14:02）两轮改动**均未获用户认可**：
  - v2 加了背景框 + 状态文字，用户反馈「小点和文字错位」「不如未修前」；
  - v3 去掉文字只留实心色点，用户反馈「改得丑死了」「不如未修前」，并指出我不该在错的方案上继续改。
- 处置：**`StatusGlyph` 已完整回退到 v1 图标版**（done=CheckCircle2 primary / in_progress=CircleDot / todo=Circle），`npx tsc --noEmit` EXIT=0。v1 是当前线上形态。
- 教训：用户说「换一个合适的角标」时，我不该凭猜测连续换形态——应先回退到用户认可的基线，再问清「合适的角标」具体指什么（是纯色块 / 带状态文字 / 还是保留图标只调样式），对齐诉求后再动手。
- 后续：待用户明确角标形态诉求后再迭代；featureList 与 memory 的 v2 行同步标注「已回退」。

## v4 修复：保持图标形态，修三点缺陷 + 三元素对齐（同日 14:22，用户逐条反馈）

用户否掉换形态的思路，改给三条**具体可执行**反馈，本轮据此一次修好（仍纯图标、零 i18n 新键）：

1. **图标偏高、与标题不同横线**：实测标题首行渲染 28px（`text-[15px] leading-6` 实际行盒 28），而 v3 把角标容器改成 24px 且去 mt，中心 345 低于目标 → 角标偏高。
2. **图标要有「外圆+圆心」且分色**：进行中=绿 `CircleDot`（外圆+实心圆心，lucide 自带配套）、待办=灰 `Circle` 空心、完成=打勾 `CheckCircle2`（primary）。
3. **外圆与圆心大小匹配**：`CircleDot` 图标本就是配套外圆+同心圆心，尺寸自洽。

**对齐校准（核心，实测驱动）**：用户指出角标、优先级 Badge、行尾删除按钮三者不在同一水平线、删除按钮位置是对的。只读探针实测（建 urgent 任务）：
- 修前：角标中心 345 / 优先级 Badge ~346 / 删除按钮 351 —— 角标与优先级偏高约 5-6px。
- 修法：角标容器 `size-7`(28px) + `mt-1`(4px) → 中心 351；优先级 Badge `mt-0.5`→`mt-2`(8px) → 中心 351。
- 修后实测三者中心**全部 = 351**（glyph 351 / prio 351 / del 351），对齐删除按钮。

- 落点：仅 `PiTaskTab.tsx`（`StatusGlyph` 容器 class、优先级 Badge `mt`），零 i18n 新键，不碰端点/D1/权限。
- 验证：`npx tsc --noEmit` EXIT=0；只读探针实测三者中心均 351；图标三态 aria 待办/进行中/已完成、进行中 CircleDot 含外圆+圆心、完成含打勾 path。
- 结论：不改形态，只修对齐与图标语义色，用户三点反馈全部落地。

## v4 补充：完成打勾角标改蓝（同日 14:34）

- 用户反馈：已完成态的打勾角标改为蓝色/靛蓝。
- 改动：`StatusGlyph` done 分支 `CheckCircle2` 颜色 `text-primary`→`text-blue-500`（单行，仍纯图标不可点击）。
- 验证：`npx tsc --noEmit` EXIT=0；探针实测完成态打勾图标 color=`oklch(0.623 0.214 259.815)`（=blue-500，新版 Tailwind 输出 oklch 格式，色相 259.8 为蓝），确认变蓝。
- 三态色定稿：待办=灰 `Circle` / 进行中=绿 `CircleDot` / 完成=蓝 `CheckCircle2`。
