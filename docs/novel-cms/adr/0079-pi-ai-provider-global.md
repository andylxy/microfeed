# ADR-0079: Pi AI 提供商改为全站共享配置

ADR-0077 D7 把 `pi_ai_provider` 与九张个人数据表一起按 `owner_user_id` 隔离，并登记进 `USER_OWNED_TABLES`。实际运行暴露两个问题：①super_admin 配好第三方 provider 后，其他有 Pi 使用权限的管理员名下没有行，`modelTargets` 为空、`ensurePreferredModel` 不切换，卡在本地不可用的 Workers AI，AI 不回复；②删掉配置者账号会连带删掉全站正在用的 provider。本项目是单部署 + 多用户 + RBAC 角色，不存在租户概念；provider 属于基础设施配置（与全局 `settings` 同类），不属于个人数据。本决策把 provider 改为全站共享。

- 状态：Accepted（2026-11-18 拍板）
- 关联：ADR-0077（D7 provider 直连，本决策修正其归属模型）、ADR-0078（Pi 九页权限，provider 页归属不变）
- 依据：`docs/plan/2026-11-18-pi-chat-model-selector.md` 与本轮改造 diff

## 决策

1. **D1 读取全局**：`listAiProviders` / `getAiProvider` / `updateAiProvider` / `toggleAiProvider` / `deleteAiProvider` / `recordAiProviderError` 去掉 `owner_user_id` 过滤与参数；`buildModels` / `modelTargets` / `listModelChoices` / `resolveModelChoice` 同步去掉 owner 参数。
2. **D2 owner 降级为创建者审计**：`createAiProvider(db, createdBy, id, input)` 仍写 `owner_user_id`，只记录谁建的，不参与读取过滤。列与表结构不变（无迁移）。
3. **D3 权限交给 RBAC**：谁能读 / 改 provider 由 `content:pi-providers:read|manage` 决定；不再用 owner 做隐式访问控制。
4. **D4 删号不删配置**：`pi_ai_provider` 移出 `USER_OWNED_TABLES`、列入 `USER_DELETE_EXEMPT`（与 `ext_api_access_log` 同列，删号后保留）。
5. **D5 读路径去重**：同一 `(base_url, model_id)` 可能因历史按账号配置出现多行；`buildModels` / `modelTargets` / `listModelChoices` 统一去重（保留 priority、id 最小的一条），管理页仍展示全部以便清理。

## 考虑过的选项

- **建号自动 seed 一条 provider**：不推荐。仍是每人一份、密钥与优先级重复维护，只把问题藏起来。
- **迁移把 `owner_user_id` 改名 `created_by`**：不推荐。SQLite 改列需重建表，收益只是命名更准；审计语义已在代码注释固定。
- **全局 provider + 个人覆盖双层**：不推荐。当前没有「个人想要不同 provider」的实际需求，双层解析显著增加复杂度。

## 后果

- **代码**：store 6 个函数、providers 4 个函数 + `callWithFallback` 选项、handlers 7 个函数、5 个 ajax 端点、`PiAssistant` 2 处调用去掉 owner。
- **删号清单**：`USER_OWNED_TABLES` −1（`pi_ai_provider`）、`USER_DELETE_EXEMPT` +1；`user-delete-coverage.test.ts` 的 userScoped 总数仍 27（25 随账号删 + 2 豁免）。
- **快照**：`SNAPSHOT_TABLES.ephemeral` 不变（`api_key_ref` 指向本部署 secret，恢复后需运维重配，与 owner 归属无关）。
- **行为变化**：任意具备 `content:pi-providers:read` 的管理员都能看到全站 provider；具备 `manage` 的都能改。原先靠 owner 隔离形成的「各看各的」不再存在。
- **数据清理**：本地实例软删历史补丁行 `snv68fl-xi`（曾用于给第二个账号临时补 provider），保留 `snv68fl`。
