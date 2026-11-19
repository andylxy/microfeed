## 功能：Pi 全模块取消软删除（删除即物理删除）

- **状态**：已完成
- **日期**：2026-11-18

### 落点
- 层级：`src/server/pi`（store / handlers / action-log / tools / pending-actions）+ `src/pages/[adminPath]/ajax/pi`（端点）+ `src/shared`（类型 / 错误键 / i18n）+ `migrations`
- 分层约束：DDL 只进 migrations；读取与级联在 server 层；前端无需改（沿用 DELETE 端点）
- 是否新增模块：否

### 查重与扩展点
- 既有实现：`softDelete*` / `purge*` / `markDeleting` / `clearDeleting`、`deleted_at IS NULL` 读路径、`PI_RULE_SNAPSHOT_COLUMNS` 含 `deleted_at`
- 对应扩展点：加 D1 迁移（删列）、改既有端点语义

### 影响面
- 迁移 `0207_schema_pi_physical_delete.sql`：删 7 表 `deleted_at` + `pi_session.deleting`，重建 `pi_session_owner`
- `store.ts`：`softDelete*` → `deletePiSession/deleteFact/deleteNote/deleteTask/deleteRule`；`purge*`、`markDeleting`、`clearDeleting` 删除；41 处 `deleted_at` 条件清零
- `handlers.ts`：删 purge handler、去 `deleting` 409 守卫；删除统一走物理删
- `action-log.ts`：`PI_RULE_SNAPSHOT_COLUMNS` 去 `deleted_at`；新增 `snapshotFullRow` + `rollbackDeletedRow`（整行 INSERT 重建）
- `pending-actions.ts`：规则删除改物理删 + 整行快照；`pi_rule_run` 用 claimGuard 守住
- `tools.ts`：Pi 表读路径去 `deleted_at`（非 Pi 的 book_info / fang_yao / zhong_yao 保留）
- 端点：删 `[sessionId]/purge.ts`、`notes/[id]/purge.ts`；`[sessionId].ts` DELETE 简化为 destroyStorage + 删行
- `PiSessionAdmin.deleting` 移除；`PI_ERRORS.purgeNeedsDelete` 移除（19→18）+ 两份 i18n
- D1 查询：删除均按主键/owner 点查；`pi_rule_run` 级联走 `rule_id` 索引

### 上游隔离
- 只改 Pi 模块文件与 Pi 专属迁移；非 Pi 模块的软删（book-info / ming-ci / fang-yao 等）不动
- 架构决策：`docs/novel-cms/adr/0080-pi-physical-delete.md`（Accepted）

### 验证
- 测试只写不跑；门禁由用户手动触发。
- [x] 写出/更新对应测试（pi-store / pi-handlers / pi-action-log / pi-pending-actions / pi-endpoints-d1 / pi-session-endpoints-d1 / pi-providers）
- [x] 只读探针：`git diff --check` 干净；全仓 grep 无残留 `softDelete*/purge*/deleting`

### 完成记录（做完后补，必须绑真实证据）
- 实际改动文件：`migrations/0207_schema_pi_physical_delete.sql`（新）、`src/server/pi/{store,handlers,action-log,tools,pending-actions,recall,errors,PiAssistant}.ts`、`src/pages/[adminPath]/ajax/pi/[sessionId].ts`、`src/shared/{Pi.ts,StringUtils.ts,i18n/en.ts,i18n/zh-CN.ts}`、`src/components/admin/pi/PiMemoryTab.tsx`、7 个测试文件
- 证据：`git diff --check` 无输出；全仓 grep `softDelete|purgePi|markDeleting|clearDeleting|deleted_at` 在 `src/server/pi` 只剩非 Pi 表（book_info/fang_yao/zhong_yao）
- 结果：Pi 全模块删除一律物理删除，删除可回滚（整行 INSERT 重建）
- 遗留：回滚只覆盖写审计的删除路径（规则确认删除）；REST DELETE 与会话删除不写审计，不可回滚（与改动前一致，见 ADR-0080 D5）。`yarn typecheck` / `yarn test` / `yarn migrations:check` 未运行（门禁用户手动触发）；迁移执行前需生产备份

> ⚠️ 状态标 ✅ 前，上面「证据」必须有真实内容。
