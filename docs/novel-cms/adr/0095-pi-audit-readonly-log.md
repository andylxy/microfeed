# ADR-0095: Pi 审计日志改纯只读记录，退役回滚原语与 manage 权限码

ADR-0077 D3 把「自动写 + 事后审计 + 按 log id 回滚 + 异常 flag」定为补偿机制，四件套一起进。上线 6 天（2026-11-17 → 11-23）本地库实测：`pi_action_log` 19 条流水、`rolled_back_at` 非空仅 1 条，且那一条的 `tool` 是 `ruleAutoComplete`、目标是 E2E 测试任务「E2E 周报 2026-11-22」——真实业务回滚 0 次。同时逐点核对 9 个写审计的入口，发现回滚能救的场景本来都能人工修回。据此拆开评价：**审计记录必须留，回滚原语退役**，并把页面从「按账号隔离的个人视图」改为「管理员全量追溯视图」。

- 状态：Accepted（2026-11-23 用户拍板，方案 B）
- 取代：ADR-0077 D3 的「按 log id 回滚」一项与 ADR-0080 D5 的「删除可回滚」一项（两份 ADR 的这两句已就地加修订标注指向本文；其余条款仍有效）
- 关联：ADR-0077（D3 补偿机制的审计与 flag 部分、D5 分期）、ADR-0080（物理删除本身不变，变的只是它的撤销方式）
- 依据：本地实例 `ctwh-881019-xyz` 只读探针（19 条 / 6 天 / 1 次回滚 / 平均 before 356 B、after 360 B）；`action-log.ts` 401 行、`pi-audit-rollback.test.ts` 191 行；9 个写审计调用点逐点可逆性核对

## 决策

1. **D1 退役回滚原语**：删除 `rollbackAction` / `rollbackDeletedRow` / `afterSnapshotGuard` / `getActionLog` / `MULTI_ROW_ROLLBACK_TOOLS` / `PiRollbackResult`，删除端点 `ajax/pi/audit/[id]/rollback.ts` 与 handler `rollbackPiActionHandler`，页面上的回滚按钮与二次确认一并移除。`action-log.ts` 从 401 行降到 268 行。

2. **D2 页面改管理员全量追溯视图**：列表不再按 `owner_user_id` 过滤，改为 `LEFT JOIN auth_user` 取操作人（`COALESCE(NULLIF(name,''), email)`）并新增「操作人」列。前提是 `content:pi-audit:read` 自 0206 起只授 `super_admin`（走 `*` 通配），普通账号打不开 `pi/audit`，全量视图不引入越权读路径。

3. **D3 查询维度从 2 项扩到 6 项**：`flag` / `source` / `tool`（精确匹配）/ `target_table`（4 值枚举）/ 时间范围（`written_at` T19 闭开区间）/ 关键词（`before_json` / `after_json` `LIKE` + `target_id` 等值），外加按操作人筛。记录页的价值在查询，不在操作。

4. **D4 保留 `rolled_back_at` 列与 `rollback` flag 值**：历史 1 条数据仍可读、仍可筛，只是不再写入、不再有操作入口。列与枚举都不删——删要给 22 列表重建，收益为零。

5. **D5 保留上限 `PI_ACTION_LOG_KEEP=2000` 不变**：按日均 3.2 条，2000 条够 625 天，单账号约 1.6 MB；仍按账号各留 2000，避免单账号刷爆全表。

## 考虑过的选项

- **保留现状（A）**：不选。180 行并发正确性代码（认领令牌、等值比对、删除重建、唯一约束碰撞）常年不动，而 6 天真实使用 0 次。
- **只隐藏前端按钮、保留后端 API（C）**：不选。留下「有 API 没 UI」的死代码，`manage` 权限码还得养着，比改与不改都差。
- **连页面一起砍、只留表（D）**：不选。用户明确要「记录用于检查和追溯」，页面是唯一入口。
- **新增 `content:pi-audit:read-all` 码给管理员、保留个人视图给普通用户（两套码）**：不选。该码只授超管，两套码等于一条永远走不到的分支。

## 后果

- **能力损失**：误删规则无法一键恢复原 `id`，只能照 `before_json` 整行快照手工重建（重填 7 个字段：name / kind / message / schedule_spec / timezone / enabled / next_run_at）。缓解：规则删除本身要人在待确认页确认一次，`delete` 记录的 `before_json` 一直是整行快照，页面提供「复制 JSON」入口。
- **隐私面扩大**：超管能从审计页看到所有账号的 Pi 数据快照（笔记正文、任务说明、事实内容）。这是「全量追溯」的必然代价，写进 `RbacPermissionDocs` 的 caveats。
- **索引变更**：全量视图的 keyset 分页 `ORDER BY written_at DESC, id DESC` 走不到 `pi_action_log_owner (owner_user_id, written_at, id)` 左前缀，迁移 0218 做三件事——新增 `pi_action_log_written (written_at, id)`、新增 `pi_action_log_flag_written (flag, written_at, id)`（只有单列 `pi_action_log_flag` 时 `flag=?` 分支仍带 `USE TEMP B-TREE FOR ORDER BY`）、删掉被复合索引左前缀覆盖的单列 `pi_action_log_flag`。`pi_action_log_owner` 保留（按操作人筛仍用得上，实测走它的等值查找）；`source` 单筛不单独建索引（19 行副本实测走全表扫，加索引的写入成本不抵收益）。关键词 `LIKE '%…%'` 无索引前缀，该分支必然全表扫 + 排序，靠单账号 2000 行上限与页面默认日期收窄兜住。
- **权限码 80 → 79**：`content:pi-audit:manage` 在 5 处退役（`rollback.ts` / `seed.ts` / `Constants.ts` / `RbacPermissionDocs.ts` / 迁移 0206 历史行不改 + 新退役迁移）。
- **错误码少 1 个**：`PI_ERRORS.actionRollbackFailed` 退役，i18n 双语言各删 1 键。
- **测试**：`pi-audit-rollback.test.ts` 191 行 6 用例整体删除；`pi-action-log.test.ts` 删回滚相关用例、补查询维度用例。
- **快照一致性**：已登录用户的权限快照里可能残留 `manage` 码，直到下次登录/角色变更触发 `refreshUserSnapshotStatements`。该码已无端点消费，无安全影响。
- **未做**：`snapshotRow` 的列白名单不统一成整行快照。`pending-actions` 的 `after_json` 是手工拼的预期字段对象、写入后不回查整行，强行统一要多一次 SELECT；回滚退役后子集与整行只影响记录信息量，不影响正确性。
