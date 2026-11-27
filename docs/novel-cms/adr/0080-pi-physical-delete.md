# ADR-0080: Pi 全模块取消软删除，删除一律物理删除

ADR-0077 给 `pi_*` 表统一加了 `deleted_at` 软删列，会话另有 `deleting` 栅栏列与 purge 两段式物删。实际使用中软删带来三份负担：①每个读路径都要带 `deleted_at IS NULL`；②删除后行仍在库里，管理页与下拉要额外过滤；③purge 端点与 `deleting` 栅栏是软删的补丁，前后端各多一条链路。

- 状态：Accepted（2026-11-18 拍板）
- 关联：ADR-0077（Pi 数据载体）、ADR-0079（provider 全局化）
- 依据：迁移 `0207_schema_pi_physical_delete.sql`、本轮改造 diff

## 决策

1. **D1 删除即物理删除**：会话 / 事实 / 笔记 / 任务 / 规则 / provider 的 DELETE 端点直接 `DELETE FROM`，所有读路径不再带 `deleted_at IS NULL`。
2. **D2 删列**：迁移 0207 删掉 7 张表的 `deleted_at` 与 `pi_session.deleting`，并重建 `pi_session_owner (owner_user_id, updated_at, id)`。
3. **D3 去掉 purge**：删除 `ajax/pi/[sessionId]/purge` 与 `ajax/pi/notes/[id]/purge` 两个端点及对应 handler、`purgeNeedsDelete` 错误键；会话删除简化为「destroyStorage → DELETE 行」。
4. **D4 级联清理**：Pi 表没有外键，删除时同批清理从属行——事实 → `pi_fact_review`（`fact_id` / `other_id`）、规则 → `pi_rule_run` + `pi_pending_action`。`pi_rule_run` 无 owner 列，用 `EXISTS` 守 `pi_rule` 归属，防跨账号误删。
5. **D5 删除可回滚（覆盖写审计的删除路径）**：删除动作的审计 `before_json` 改存**整行快照**（`snapshotFullRow`），`after_json` 记 null；回滚改走「目标行不存在 → 按整行 INSERT 重建」。覆盖范围 = 写 `pi_action_log` 的删除路径（`proposeRuleChange` 确认删除）。REST DELETE 端点沿用改动前的行为——不写审计，因此不在回滚范围；会话删除还涉及 DO 存储，同样不可回滚。（2026-11-23 部分取代：`ADR-0095 D1` 退役了一键回滚，「按整行 INSERT 重建」不再有代码路径；**整行快照本身保留**，页面「复制 JSON」输出照它就能手工重建。覆盖范围那句仍成立）

## 考虑过的选项

- **保留软删、只改交互文案**：不选。用户明确要求全模块物理删除。
- **删除不可回滚**：不选。会丢掉「回滚一次删除」的既有能力，且要删测试。
- **保留 `deleted_at` 死列**：不选。读路径的 `deleted_at IS NULL` 会继续误导维护者，且索引多占一列。

## 后果

- **迁移**：0207 删 8 列 + 重建 1 索引；rollback 段只恢复列结构，不恢复历史软删数据（物理删除不可逆）。
- **API**：两个 purge 端点下线；`PiSessionAdmin.deleting` 字段移除；`errors.pi.purgeNeedsDelete` 键移除（`PI_ERRORS` 19→18 键）。
- **审计**：删除动作的 `before_json` 变大（整行）；旧数据里的删除快照若缺 `owner_user_id` / `created_at`，回滚返回 409 `actionRollbackFailed`。（2026-11-23：回滚与 `actionRollbackFailed` 均已由 ADR-0095 退役，这条后果随之失效）
- **回滚范围**：只有写审计的删除（规则确认删除）可回滚；REST DELETE 与会话删除不可回滚，与改动前一致。若后续要让页面上删掉的数据也能恢复，需要给各 DELETE 端点补审计写入。（2026-11-23：现在**没有任何删除可回滚**；记下审计的删除仍能从 `before_json` 看出被删内容，REST DELETE 与会话删除依旧无记录）
- **回滚粒度**：只重建 `pi_rule` 本身；同批被删的 `pi_rule_run` 与其它 `pi_pending_action` 不恢复（执行历史属一次性流水）。（2026-11-23：手工重建时同样只补 `pi_rule` 一行）
- **迁移前清理**：0207 在删列前先物理清掉 7 表的历史软删行，否则读路径去掉 `deleted_at IS NULL` 后这些行会「复活」。
- **孤儿风险**：FTS 派生表的已删行由 JOIN 过滤，重建索引时清理；`pi_rule_run` / `pi_pending_action` 随规则删除；`pi_fact_review` 随事实删除。
