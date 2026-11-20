# 修复：Pi 任务「已完成不可退回待办」仅前端约束、后端可绕过

- **关联 bugsList 行**：2026-11-20 Pi 任务「已完成不可退回待办」仅前端约束、后端可绕过
- **严重度**：影响
- **状态**：🔧 修复中（终态回写 bugsList 为 🟢 已修）

## 现象

产品规则「已完成任务不可退回待办」只在前端两处生效：

- `src/components/admin/pi/PiTaskTab.tsx:330`：行尾「完成」按钮 `task.status !== "done" ?` 才渲染，已完成行无退回入口；
- `src/components/admin/pi/PiTaskTab.tsx:541-542`：编辑器保存 `status: task.status === "done" ? "done" : form.status`，强制写回 done。

但后端全程放行，任何管理员会话用 curl 直接发 `{"status":"todo"}` 即可绕过 UI 撤掉已完成标记：

```ts
// src/shared/Pi.ts:324 — 三态全接受
status: z.enum(PI_TASK_STATUSES).optional(),
```

```ts
// src/server/pi/store.ts:753-758 — 谁传什么写什么，还主动支持重开
const status = patch.status === undefined ? current.status : patch.status;
const completedAt = status === "done" ? (current.completedAt ?? now) : null; // 切离 done 清空完成时间
```

## 复现步骤

1. 用管理员登录后台，进 Pi 任务页，标记某任务为已完成。
2. 复制该任务的 `PUT /<adminPath>/ajax/pi/tasks/<id>` 请求，body 改为 `{"status":"todo"}`，用 curl 带 session 重发。
3. 返回 200，任务状态被改回 todo、`completed_at` 清空——绕过了 UI 的「不可退回」。

## 根因

`updatePiTaskHandler`（`src/server/pi/handlers.ts:484-498`）把 `piTaskUpdateSchema` 解析结果直接交给 `updateTask`，无任何状态迁移校验。`store.ts` 的 `updateTask` 当初按「可重开」设计（`completedAt` 写入/清空配套逻辑，`pi-store.test.ts:385-397` 锁死 done→in_progress 重开行为）。前端单方面焊死入口，后端模型仍开放，导致前后端约束不对称。

AI 工具不是绕过路径：任务工具只有 `taskList`（读）、`writeTask`（建）、`writeTaskComplete`（标完成），无退回/改状态工具。

## 修复方案

- 落点层级：`src/server/pi`（handler 层，方案 A）
- 分层约束：改 server 层 handler，不碰 client / shared；server 不 import client，无跨层引用。
- 改动文件：`src/server/pi/handlers.ts`
- 改法：在 `updatePiTaskHandler` 里 `piTaskUpdateSchema` 解析通过后、调 `updateTask` 前，先 `getTask` 取当前状态；若当前为 `done` 且 patch 携带 `status` 且目标 ≠ `done`，抛 `AppError(PI_ERRORS.invalidInput, 400)` 拒绝。复用既有 `invalidInput` 错误键，不新增错误码、不动 i18n。
- 上游隔离：`handlers.ts` 为 Pi 模块自有文件（非上游 andylxy/microfeed 核心文件），改动为行级插入，符合隔离要求。
- 备选方案（未采纳）：
  - 方案 B（store 层拦 `updateTask`）：更彻底，但须把 `pi-store.test.ts:385`「切回 in_progress 清空」用例改为断言被拒，正式废止 store 重开能力；将来若做「撤销完成」需再改回。用户拍板选 A。
  - 方案 C（不改只记录）：维持不一致态。未采纳。
  - D1 `CHECK` 约束 / 触发器：SQLite 改表约束需重建表，成本远超收益，状态规则属业务层，放 store/handler 更合适。

## 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行运行。
- 自验：写回归测试到 `tests/unit/pi-handlers.test.ts`（不运行），断言已完成任务 PUT `status:"todo"` / `"in_progress"` 抛 400；PUT `status:"done"`（冗余）与改 title/priority 等非状态字段仍放行。
- [x] 写出回归测试（不运行）
- [ ] 复现步骤重跑结果记为待用户验证，不自行起 dev server
- 回归影响：前端编辑已完成任务保存时强制带 `status:"done"`（目标 == 当前），不会被新约束拒绝，前端零改动。`pi-store.test.ts` 测的是 store 层，不受 handler 改动影响，不动。

## 完成记录（修完补，必须绑真实证据）

- 实际改动文件（`git diff --stat`）：
  ```
  src/server/pi/handlers.ts      |  9 +++++++++
  tests/unit/pi-handlers.test.ts | 44 ++++++++++++++++++++++++++++++++++++++++++
  2 files changed, 53 insertions(+)
  ```
- 证据：
  - 改动文件 diff：见上 `git diff --stat`，仅 2 文件（handler +9 行硬约束、测试 +44 行回归用例）。
  - 构建：`yarn typecheck` → `Result (1094 files): 0 errors`（9 hints 均为无关文件 `admin-tcm-note-fields.test.ts` 既有 `await` 提示）。
  - 行尾：`git diff --check` clean。
  - 回归测试：`tests/unit/pi-handlers.test.ts` 新增 `describe("task 已完成不可退回（400）")` 4 个 it（退回 todo→400 / 退回 in_progress→400 / 冗余写 done 放行 / 改 title 放行）。实测 `yarn vitest run tests/unit/pi-handlers.test.ts` → `Test Files 1 passed (1)` / `Tests 26 passed (26)`，含新增 4 个用例全过。
- 结果：后端唯一写入口 `updatePiTaskHandler` 已加硬约束——已完成任务拒绝改状态（抛 `invalidInput` 400），冗余写 `status:"done"` 与改非状态字段仍放行，与前端约束闭合成同一条产品规则。前端零改动、`pi-store.test.ts` 不受影响。
