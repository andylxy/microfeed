# ADR-0092: Pi 任务加「异常」态——执行器跑失败时把目标任务标 error 并留失败原因

- 状态：Proposed（2026-11-23 用户逐条拍板，待最终审核；用户已确认「按推荐选中」）
- 关联：ADR-0084（任务三态 `todo`/`in_progress`/`done`，本 ADR 扩为四态）、ADR-0088（Pi 域时间锁 `T19`）、ADR-0089（执行器规则）、ADR-0091（执行器跑完一轮即完成）
- 依据：用户 2026-11-23 对话。原始诉求「任务完成后要变更状态，执行失败要加异常态并发失败通知，自动化必须有执行能力 + 执行完成后的处理结果能力」。用户另明确：**项目刚起步、表结构可改，不用 `ext*` 扩展列，加专用字段**（否决了本 ADR 初版的 `ext4` 方案）。

## 背景

用户手动跑「每日任务摘要」（`demo_r04`，digest 类型）后，期望任务状态随之流转。澄清后定位到真实缺口不是「没有执行能力」（executor 类型已有，ADR-0091 跑完即标 done），而是：

- 执行器跑**成功** → 任务标 `done`（ADR-0091 已实现）。
- 执行器跑**失败** → 只在 `pi_rule_run` 记 `failed` + 发一条失败通知（`scheduling.ts:249` `failureNotificationStatement` 已存在），**任务状态一动不动**，还停在 `todo`。

用户要「执行完成后的处理结果能力」——失败也得在任务上留痕。现状任务只有三态（`Pi.ts:224`），没有「异常」态承载这个留痕。

## 决策

1. **D1 任务状态三态扩为四态，新增 `error`**：`PiTaskStatus` 加 `"error"`，`PI_TASK_STATUSES` 同步。`status` 列是 TEXT 且无 CHECK 约束（0209 迁移注释明说），改枚举不改 DDL、不动索引。
   - `error` 由**执行器跑失败**写入；人也可通过「清除异常」写回（见 D5）。它是执行器引入的状态，语义是**信息性的「上次没成功」**，非终态。
2. **D2 执行器失败时，同批把目标任务标 `error` + 失败原因落专用列 `failure_detail`**（方案 B 核心）：
   - 新增专用列 `pi_task.failure_detail TEXT`（可空，无失败时 NULL）。**不占用 `ext*` 扩展列**——扩展列留给「以后不知道存啥」的兜底，语义明确的失败原因应own 一列（用户明确要求）。
   - 触发点在 `fireRule` 的统一 failed 路径（`scheduling.ts` executor 失败分支）。执行器 run 失败时，在**同一个 `db.batch`** 里追加：
     `UPDATE pi_task SET status='error', failure_detail=?, updated_at=? WHERE owner_user_id=? AND id=? AND status<>'done'`。
   - `failure_detail` 存 JSON（沿用项目「结构化数据存 TEXT 列 + 应用层 parse 守卫」惯例，同 `pi_action_log.after_json` / `pi.digest.v1`）：
     `{"ruleId":"...","error":"...","at":"<T19>"}`
     - `ruleId`：可追溯到哪条执行器规则失败（一个任务可能被多条规则认领）。
     - `error`：错误文案（与发失败通知的 `clampNotificationBody(error)` 同源）。
     - `at`：失败时间，`T19` 格式（ADR-0088 Pi 域铁律；**不另开 `failed_at` 列**，时间就在此）。
   - **只留最后一次失败**（用户拍板）：再次失败覆盖 `failure_detail`，不保留历史。完整失败历史去审计 `pi_action_log` 查（本就记整行快照）。不加「任务失败记录」表。
   - **原子性**：标 error 与 run 写 failed、发通知必须同一 `db.batch`，否则出现「run 记 failed 但任务没标」或反之。沿用 `fireRule` 既有 batch 惯例。
3. **D3 `done` 是吸收态，失败不打回**（用户拍板）：UPDATE 带 `WHERE status<>'done'` 守卫。已收口的任务不因一次（可能是迟到/重复的）失败翻成 error——否则「完成」不可信。
4. **D4 `error` 自动重试，G1-a 闸门不拦 error**（用户拍板路 P）：
   - G1-a 闸门（`scheduling.ts`）只对目标 `done` skip，**`error` 不在 skip 名单** → 下一轮到点照跑 agent，再失败就覆盖 `failure_detail`。
   - 理由：执行器价值在无人值守自愈（ADR-0091 talorys 参照系）。瞬时故障（AI 超时/网络抖动）下轮自然恢复。`error` 告诉你「上次没成」，不掐停自动化。
   - **代价（诚实登记）**：`error` 非终态，持续性失败的任务会停在 error 并每轮烧一次 AI。缓解：`failure_detail.at` + run 历史看失败频率；真要止损由人停用规则（`enabled`）。
5. **D5 digest / reminder / agent_prompt 失败不碰任务状态**：只有 executor 规则有「目标任务」。digest 只读聚合、面向一批任务、无目标，失败只走既有 failed run + 通知，不标任何任务 error。让「异常」态语义保持单一。
6. **D6 失败通知沿用既有机制**：`failureNotificationStatement` 已在跑，本 ADR 不动它，只在其旁补「标任务 error」一步。
7. **D7 人可清除异常，回 `todo` 并清 `failure_detail`**（用户拍板）：
   - 任务页对 error 任务给「清除异常」按钮 → 状态改回 `todo`、**同时清空 `failure_detail`**（NULL）。否则留「状态待办、却挂着失败原因」的自相矛盾。
   - 不设独立「重试」按钮——路 P 下下一轮自动重跑，清除只是「我知道了、恢复正常流转」，不新增执行入口。
   - `updateTask` 需在状态从 `error` 改走时连带清 `failure_detail`。
   - `writeTaskUpdate` 执行器工具仍不给 `status`（执行器不能自行改状态，ADR-0091 口径不变）。

## 不做的事（边界）

- **不让 digest 执行任务**：digest 只读聚合是职责；用户原始误解通过「另用 executor 规则」解决，不改 digest。
- **不自动标 `in_progress`**：agent 一轮几十秒，跑前标 in_progress、跑完立刻变 done/error，一闪而过纯属噪音（方案 C 否决）。
- **不动 ADR-0091 成功路径**：跑成功标 done 一字不改，本 ADR 只补失败侧。
- **不加新权限码 / 新页面**：异常态是任务页既有资源的新状态值，沿用 `pi-tasks:manage`。
- **不加失败历史表**：只留最后一次失败（D2）。

## 落点与影响面

- **`migrations/0216_*`**：`ALTER TABLE pi_task ADD COLUMN failure_detail TEXT`（对齐项目 `ALTER TABLE ... ADD COLUMN` 惯例，如 0009/0011/0015）；头注释登记语义 + 引用 `ADR-0092` 供 `check-adr.ts` 校验。`status` 加 `error` 无需 DDL、无存量回填。
- **`src/shared/Pi.ts`**：`PiTaskStatus` 加 `"error"`；`PI_TASK_STATUSES` 加 `error`；`piTaskUpdateSchema.status` 随 z.enum 自动跟随；新增 `failure_detail` 解析类型 + parse 守卫（沿用 `PiDigestNotification` 惯例）。
- **`src/server/pi/store.ts`**：`rowToTask` 读 `failure_detail`；`createTask`/`updateTask` 读写 `failure_detail`（含 D7 清除时置 NULL）；INSERT 列清单同步。
- **`src/server/pi/scheduling.ts`**：`fireRule` executor 失败分支同批追加「标 error + 写 failure_detail」（D2/D3/D4）。
- **`src/components/admin/pi/PiTaskTab.tsx`**：`error` 状态角标（配色区别于 todo/in_progress/done）、编辑器展示 `failure_detail` 原因、「清除异常」按钮（D7）。
- **`src/shared/i18n/zh-CN.ts` / `en.ts`**：状态标签 `error`、异常提示、清除异常文案，双语对齐。
- **测试（只写不跑）**：`pi-store.test.ts`（error 读写 + failure_detail）、`pi-rule-executor.test.ts`（executor 失败 → 任务标 error + failure_detail 有 ruleId/error/at + done 任务不回退 + error 不被 G1-a 拦）、`pi-handlers.test.ts`（清除异常回 todo + 清 failure_detail）。门禁由用户手动触发。

## 后果

- **正面**：任务具备完整执行生命周期留痕——成功 done、失败 error，失败原因在任务上直接可见，满足「处理结果能力」。专用列语义清晰，不污染 `ext*`。
- **代价**：状态三态变四态，前端按状态分支处（角标/筛选/颜色）都要多一档；`error` 是执行器引入的状态混进业务状态，靠 D1/D4/D7 边界约束。
- **风险**：一个任务被多条 executor 规则认领时，后失败的覆盖 `failure_detail`（只留最后一次）。靠 `failure_detail.ruleId` 可追溯；现状无「一任务多执行器规则」实配，风险当前无实际影响面。已登记，不做失败历史（D2）。

## 参考：状态流转总览

| 执行器跑一轮 | 任务状态变化 | failure_detail |
|---|---|---|
| 成功（没抛异常） | → `done` | 不动（ADR-0091） |
| 失败（抛异常），任务非 done | → `error` | 写 {ruleId, error, at}，覆盖旧值 |
| 失败，任务已 done | 不变（D3 守卫） | 不动 |
| 目标已 done 时再触发 | 不变（G1-a 闸门 skip） | —（ADR-0089 D6） |
| 目标 error 时再触发 | 照跑（D4，不 skip） | 失败则覆盖 |
| 人清除异常 | `error` → `todo`（D7） | 清空 NULL |
