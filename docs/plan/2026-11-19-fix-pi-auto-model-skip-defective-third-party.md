# 修复：Pi「自动」模式选中不可用的第三方模型导致卡死不回落

- **关联 bugsList 行**：2026-11-19 Pi「自动」模式选模卡死不回落
- **严重度**：影响
- **状态**：🔧 修复中（终态回写 bugsList 为 🟢 已修 / ✅ 已验证）

## 现象

Pi 对话页「自动」模型下发消息，用户消息上屏但助手回复永不出现。DO transcript 硬证据：

```
pi_tasks:       status="terminal" / outcome="failed"
                error.message = "Model snv68fl/sensenova-6.8-flash-lite is not available"
pi_submissions: status="unanswered", reason="no_model"
```

## 复现步骤

1. 本地 dev 实例 `ctwh-881019-xyz`，D1 `pi_ai_provider` 有一行 `snv68fl`（sensenova，`enabled=1` 但 `api_key_cipher=NULL`）。
2. 前端模型下拉保持「自动」（默认 Workers AI glm-4.7-flash）。
3. 发任意消息 → 用户消息上屏，助手回复气泡永不出现。
4. 查 DO transcript：`pi_tasks` outcome=failed，error=`Model snv68fl/... is not available`。

## 根因

`modelTargets()`（`providers.ts:213`）列第三方时**只查 enabled，不查 cipher**，把 `snv68fl` 列进 targets；`ensurePreferredModel`（`PiAssistant.ts:145-157`）「自动」模式 `targets.find(providerRowId !== null)` 无条件选第一个第三方 → 选中 `snv68fl`。

但 `buildModels()`（`providers.ts:152`）会 `providerDefect` 过滤，`snv68fl` cipher 空 → **跳过、不进 registry**。提交时选中的模型不在 registry → `no_model` 失败，且**不回落 Workers AI 默认**。

两个口径不一致：`modelTargets`（选模用）不查缺陷，`buildModels`（装配用）查缺陷。

## 修复方案

- 落点层级：`src/server/pi`（server 层）
- 分层约束：只动 server 层装配逻辑，不碰 client / shared；无新增 D1 查询模式（复用既有 `providerDefect`）。
- 改动文件：`src/server/pi/PiAssistant.ts`（`ensurePreferredModel` 一处）
- 改法（方案 A1）：`ensurePreferredModel` 遍历第三方候选时，对每个候选调 `await providerDefect(db, env, row)`，**跳过有缺陷的行**；全部第三方都有缺陷则不设偏好 → 落回 Workers AI 默认（`this.model`）。
- 关键点：`providerDefect` 需要 `{id, baseUrl}`，而 `modelTargets` 返回的 `PiModelTarget` 只有 `{modelId, providerRowId, label}`，**没有 baseUrl**。需先 `getAiProvider(db, providerRowId)` 取整行再校验（`store.ts` 已有 `getAiProvider`）。
- 上游隔离：`PiAssistant.ts` 是上游文件，只做行级改动（改 `ensurePreferredModel` 内部逻辑），不新增文件、不改函数签名。
- D1 查询：`getAiProvider` 按 id 点查 1 行（主键），`providerDefect` 内 `readProviderKeyCipher` 再点查 1 行。均为单行主键查询，无全表扫描。

## 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`。
- 自验用只读探针把数字写进注释或本 plan。
- [ ] 写出回归测试（不运行）：`tests/unit/` 补一条——第三方候选 cipher 缺失时 `ensurePreferredModel` 不选它、回落默认。
- [ ] Playwright 复测（用户验证）：「自动」模式发消息 → Workers AI glm-4.7-flash 出回复。
- 回归影响：sensenova 配好 key 后，「自动」仍优先它（A1 保留优先第三方语义，只跳过坏行）；无第三方或全坏行时回落 Workers AI。

## 完成记录（修完补，必须绑真实证据）

- 实际改动文件（`git diff --stat`）：
  - `src/server/pi/providers.ts`：新增纯函数 `pickPreferredThirdParty(targets, fetchRow, defectOf)`（依赖注入，可纯测）。
  - `src/server/pi/PiAssistant.ts`：`ensurePreferredModel` 改为调 `pickPreferredThirdParty`，跳过坏行；import 补 `pickPreferredThirdParty`/`providerDefect`/`getAiProvider`。
  - `tests/unit/pi-providers.test.ts`：新增 `describe("pickPreferredThirdParty")` 4 条 it（跳坏行选可用 / 全坏返 null / 无第三方返 null / 行丢失跳过）。
  - `docs/bugs/bugsList.md` + 本 plan：进程日志。
- 证据（复现验证，用户浏览器实测）：
  - 修复前：DO `pi:gR4gmqB3Cix` → `pi_tasks` outcome=**failed** error="Model snv68fl/sensenova-6.8-flash-lite is not available"、`pi_submissions` status=**unanswered** reason=no_model、前端助手气泡永不出现。
  - 修复后：新会话 `Je6CCOobdCb`（session model_id=`@cf/zai-org/glm-4.7-flash`）→ `pi_tasks` outcome=**completed** result.entryId=11、`pi_submissions` status=**done** answer=11、前端助手气泡显示「修复成功」、耗时 3.7s（startedAt 1795076975031 → endedAt 1795076978779）。
  - 回归测试只写未跑（门禁由用户手动触发）。
- 结果：「自动」模式不再选中被 buildModels 跳过的第三方坏行，回落 Workers AI 默认（本地 REST transport）出回复，卡死消除。sensenova 坏行仍被跳过，待管理员在后台重录 key 后自动恢复。
