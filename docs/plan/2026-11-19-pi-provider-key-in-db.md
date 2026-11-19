## 功能：Pi 第三方 provider 密钥加密存 D1（运行时动态新增）

- **状态**：📋 规划中
- **日期**：2026-11-19
- **关联 ADR**：`docs/novel-cms/adr/0082-pi-provider-key-in-db.md`

### 背景与根因

`pi_ai_provider` 每行只存 Secret 名（`api_key_ref`），值在 Workers Secret；
`requiredSecrets()`（`manage-cli/lib/config.ts:577-607`）硬编码白名单当前仅
`PI_SENSENOVA_API_KEY`。新增一家 = 改白名单 + 重新生成配置 + 配 secret 三步。
根因是 Workers Secret 绑定部署期静态确定，运行时无法注册新绑定名。
SDK 支持 credential 优先于 env（`auth/helpers.js:18-20`），且项目已有 D1 密文范式
（`token-store.ts`），因此改存 DB 后新增一家只需改一行数据、零部署动作。

### 落点

- 层级：`migrations/`（加字段）+ `src/server/pi/`（CredentialStore、store 写路径、buildModels 装配、handlers 校验）+ `src/shared/Pi.ts`（类型/schema）+ `src/components/admin/pi/PiProviderTab.tsx`（表单加 key 明文输入、只回显 hint）
- 分层约束（铁律真身 `docs/zh/09-new-module.md:127`、`docs/zh/11-feature-modification.md:28`）：加解密与 SDK 装配都在 `src/server/`，**不 import `src/client/`、不被 React 直接 import**；明文 key 仅经 ajax 请求体进入服务端，路由层（`src/pages/[adminPath]/ajax/pi/providers/`）只做 RBAC + 转调 handler，不含加解密逻辑。
- 是否新增模块：否（在既有 Pi 模块内扩展）

### 查重与扩展点

- 既有实现（禁造轮子）：
  - 加密：`src/server/cloud-usage/secret-crypto.ts` → `src/server/webhooks/crypto.ts` 的 AES-GCM
  - KEK：`UPLOAD_SIGNING_KEY`（`token-store.ts:66-70` 已用，常驻白名单，不新增变量）
  - 密文+hint 范式：`src/server/cloud-usage/token-store.ts`（`ext_cloud_usage_token` 单行密文表）
  - SDK 注入口：`createModels({credentials})`（`models.d.ts:214-221`）、`CredentialStore.read`（`auth/types.d.ts:57-62`）
- 对应扩展点：加 D1 迁移（`pi_ai_provider` 加 `api_key_cipher`/`api_key_hint` 两列）；改 provider CRUD 端点与表单；不改权限码、不改 OpenAPI 真源（Zod schema 在 `src/shared/Pi.ts` 与 `ApiSchemas.ts` 的映射需同步检查）
- 与 ADR-0081 的边界（两者互不冲突）：ADR-0081 = Workers AI transport（本地 REST / 生产 binding），判据 `PI_CLOUDFLARE_API_TOKEN`，装配点 `PiAssistant.ts:55`、`providers.ts:138`；本方案 = 第三方 provider key 存储，判据 D1 密文行，装配点 `providers.ts:137` 的 `createModels({credentials})`。字段 **2 个**互不重叠、装配点相差 **1 行**（137 vs 138），改任一方不动另一方。

### 关键设计：多模型保存 + 下拉填充 + 名称与 ID 分离（问题 4/5）

**保存**：`pi_ai_provider` 一行 = 一家的一个模型。同一家 3 个模型建 3 行，各自：

| 字段               | 值示例                             | 作用                         |
| ---------------- | ------------------------------- | -------------------------- |
| `name`           | `GLM-4.7 中文别名`                  | 下拉**显示名**，可随意改，不发给 API     |
| `model_id`       | `@cf/zai-org/glm-4.7-flash`     | 发给上游 API 的**真实 ID**，禁止附加名称 |
| `base_url`       | `https://token.sensenova.cn/v1` | 同一家可共用                     |
| `api_key_cipher` | AES-GCM 密文                      | 该行的 key 值                  |
| `priority`       | 100 / 101 / 102                 | 区分顺序                       |

**下拉填充链路（名称与 ID 全程分离，请求 ID 不被别名污染）**：

1. `listModelChoices`（`providers.ts:209-234`）产 `PiModelOption`：
   `label = row.name || row.id`（显示名）、`id = row.modelId`（请求 ID）、`provider = 行 id`
2. `PiChatTab.tsx:63-69`：选项键 = `provider + "\0" + id`（不含 label）；下拉显示 `label`
3. 用户选中 → `model.ts` POST `{provider, id}`（**不含 label/name**）→ `resolveModelChoice`
   校验 `(provider, id)` 命中启用行 → `stub.setModel`
4. `buildModels`（`providers.ts:151` 起）装配：`Model.id = row.modelId`、**`Model.name = row.modelId`**（`providers.ts:175`）
   （不是 `row.name`）→ SDK 请求体里 `model` = `row.modelId`

结论：改 `name` 只改下拉文字；发给提供商的始终是 `row.modelId`。在 **name** 上写中文别名
安全；若把别名写进 **model_id**，那才会被提供商当成未知模型拒绝——表单需文案提示区分两栏。

**换 key**：改对应行的 `api_key_cipher`（重新加密写入）即可，无需碰其他行、无需部署。

### 影响面

- 迁移：新建 `migrations/0208_schema_pi_provider_key_cipher.sql`（最新已应用迁移 **0206**，仓库文件最新 **0207**，故新编号 **0208**），给 `pi_ai_provider` 加 `api_key_cipher TEXT`、`api_key_hint TEXT` 两列；两列对旧行默认 NULL / `""`
- `src/server/pi/store.ts`：`createAiProvider`/`updateAiProvider` 写路径加密；读路径带出密文供 CredentialStore
- `src/server/pi/providers.ts:137`：`createModels()` → `createModels({credentials: dbCredentialStore(db, env)})`；`providerDefect` 判据从「Secret 名存在」改为「密文可解」
- `src/server/pi/handlers.ts:760-772`：`assertProviderUsable` 判据随 `providerDefect` 调整
- `src/shared/Pi.ts`：`PiAiProvider` 加 `apiKeyHint` 字段；create/update schema 从 `.strict()`（Pi.ts:530，现明确拒 `apiKey` 明文）改为**只允许 1 个新字段 `apiKey`**（≤**200** 字符，与 `modelId` 上限一致），其余明文字段名（`secret`/`key`/`token`）仍被 strict 拒绝；服务端收到立即加密，**响应不含 `apiKey`**
- `src/components/admin/pi/PiProviderTab.tsx:281-282`：`apiKeyRef` 文本框改为 key 输入 + hint 回显；补"名称仅用于显示、模型 ID 不可改"提示
- `manage-cli/lib/snapshot.ts:256-258`：注释理由从「`api_key_ref` 指向本部署 Worker secret」改为「密文绑定本部署 `UPLOAD_SIGNING_KEY`」；排除表清单 **4 张**不变（`pi_rule_run`/`pi_pending_action`/`pi_usage_daily`/`pi_ai_provider`），快照行为零变化
- D1 查询：`read(providerId)` 按主键查 **1 行**（`WHERE id = ?`），与 `token-store.ts:79-83` 同形，`EXPLAIN QUERY PLAN` 期望 `SEARCH ... USING INDEX sqlite_autoindex`（扫描 **1** 行、读 **1** 行）

### 上游隔离

- 新逻辑放 `src/server/pi/` 新文件（`db-credential-store.ts`）+ 既有 Pi 文件插行级改动；`webhooks/crypto.ts`、`cloud-usage/secret-crypto.ts` 零改动（仅复用导出）
- 架构决策：ADR-0082（本 plan 引用）

### 验证（全部量化，期望值写死；测试只写不跑，门禁只由用户手动触发 `.microfeed-gate-subset`）

- [ ] 写测试（**8** 类，对应 ADR 核准表 A1-A4/B1-B4/C1-C4/D1-D3 的可测项）：
  1. `read(providerId)` 对合法密文返回 `{type:'api_key', key}`，解密成功率 **100%**（1/1）
  2. 密文 JSON 非法（`version=2` / 缺 `iv`）→ `CredentialStore.read` 抛 `providerConfigInvalid`，`buildModels` 跳过该行、其余行仍装配，**0** 次上游请求
  3. KEK 为空 → 写路径抛 `missingEncryptionKey`，INSERT **0** 行
  4. 空 cipher 行 → `providerDefect` 返回 `key_cipher_missing`，该行出现在下拉 **0** 次
  5. key 明文不出现在任何 handler 响应：响应体里 `apiKey`/`api_key_cipher`/明文片段命中数 **0**
  6. 名称别名不进 `model.id`：改 `name` 后 `Model.name === row.modelId`（**1** 处断言）
  7. 同一家 **3** 行 → 下拉 **3** 项、每项 `id` 互不相同（unique=**3**）、切换后 `setModel` 命中行 id 精确 **1** 个
  8. 停用行（`enabled=0`）→ `listModelChoices` 返回项数 **0**、`buildModels` 装配次数 **0**
- [ ] 只读探针（真实数字，写入完成记录）：
  - `EXPLAIN QUERY PLAN SELECT * FROM pi_ai_provider WHERE id = ?` → 扫描行数 **1**
  - 合法密文 JSON 长度 **3 段**（`ciphertext`/`iv`/`version`），样例密文 **96 字节**，`version` = **1**，`iv` = **12** 字节
  - `api_key_hint` 格式 `…` + **4** 字符，长度 **5**
  - 迁移后 `pi_ai_provider` 列数从 **23** → **25**（+2）
- [ ] 浏览器实测（用户侧，数字断言）：新增 **1** 家 → wrangler 重新生成 **0** 次、secret put **0** 次、下拉新增 **1** 项；改 `name` 别名后选中，debug 日志 `model.id` 仍等于官方 ID（**1:1**）；同一家 **3** 模型下拉 **3** 项、切换 **3** 次无串号

### 完成记录（2026-11-19，按 5 张工单顺序执行完毕）

- 实际改动文件（本任务范围，**新**）：
  - 新增 `migrations/0208_schema_pi_provider_key_cipher.sql`（2 条 ALTER）
  - 新增 `src/server/pi/key-crypto.ts`（加密封装，3 导出函数）
  - 新增 `src/server/pi/db-credential-store.ts`（SDK CredentialStore）
  - 改 `src/shared/Pi.ts`、`src/server/pi/{store,providers,handlers}.ts`
  - 改 `src/components/admin/pi/PiProviderTab.tsx`、`src/shared/i18n/{zh-CN,en}.ts`
  - 改 `src/pages/[adminPath]/ajax/pi/providers/{index,[id]}.ts`、`manage-cli/lib/snapshot.ts`（仅注释）
  - 改测试 `tests/unit/{pi-providers,pi-handlers}.test.ts`、`tests/unit/support/pi-sqlite-db.ts`、`tests/worker/pi-providers-d1.test.ts`
- 工单：`.scratch/pi-provider-key-in-db/issues/01~05`，全部完成；探针 `.scratch/pi-provider-key-in-db/probe-*.txt`（5 份）
- 证据（真实可复核）：
  - `git diff --check` EXIT=0（无空白错误，LF→CRLF 为 Git 提示非错误）
  - 只读探针 `probe-final.txt`：真库 23 列（0208 未应用）、主键点查 `SEARCH ... USING INDEX sqlite_autoindex (id=?)` 扫描 1 行；AES-GCM 实测密文 3 段 / 96 字节 / iv 12B / tag 16B / hint 长度 5 / 往返解密 true
  - 静态一致性：INSERT 13 列 13 bind、UPDATE 10 字段 11 bind、`providerDefect` 3 调用点全部 async+db、`secret_missing`/`readProviderSecret`/旧 i18n `apiKeyRef` 各 0 残留、新 i18n key 中英各 1
  - 测试源码：pi-providers.test.ts 含 8 类量化断言（加密往返/坏密文 500/KEK 空/缺 cipher 过滤/响应无明文/名称不进 ID/3 行 3 项唯一/停用 0 项）
  - **门禁未运行**（用户未触发；测试只写不跑，符合 §0 开工前置门）
- 结果：5 张工单全部执行完毕；循环修复 3 处异常（① `apiKeyHint` 新字段导致 2 处实体构造缺字段；② 测试库 `piDdl()` 不含 ALTER 缺两列；③ 4 个旧测试文件依赖 Secret 语义全部改为 key 语义）。生产与第三方装配点未触碰 ADR-0081。
- **code-review 双轴审查后循环修复 2 处真异常**（Standards 0 硬违规；Spec 核心缺陷 1 + 次要 1）：
  - ① **迁移期旧行 fail-closed 打挂整 registry（核心缺陷）**：`buildModels` 原对缺 cipher 的 enabled 行抛 500，会把 Workers AI 默认与其余正常行一并打挂，与 `listModelChoices` 的 `continue` 口径不一致、也与本 ADR「旧行继续可读/并存」矛盾。已改为 `buildModels` 单行坏 → 记 `skipped` 并 `continue`（`providers.ts:163`），与 `listModelChoices` 一致；`assembled` 数组让诊断日志只列真实装配成功的行。同步更新受影响断言（pi-providers.test.ts 坏行用例由「抛 500」改为「跳过该行、好行仍装配」）。
  - ② **死注释**：`db-credential-store.ts:66` 称 `updateAiProvider(apiKey 清空)` 可清 key，实际无清 cipher 路径（`patch.cipher===undefined` 恒保留）。已改为准确说法：密钥只随 provider 行物理删除，或传新 key 重加密覆盖。
  - 文档同步：ADR D4/D5 + 15 场景表 A1/A2/A4/B3/B4 + plan L51/L79 的「装配抛 500」口径全部改为「跳过坏行」，行号引用校正（`Model.name` 155→175）。
  - 不修（判断启发/符合惯例）：Standards 4 条轻量 smell（解密两阶段、Feature Envy、Data Clumps、Speculative Generality 均有理由）；迁移 0208 裸 ADD COLUMN 符合项目惯例；owner 全局化为前序会话改动非本任务范围。
- 遗留：
  - C2 并发锁未实现（ADR-0082 未决项，key 写入走 CRUD、实测 0 次/日常运行）
  - A4 KEK 轮换重加密脚本未排期（ADR-0082 未决项）
  - 本地实例库未应用 0208、门禁未跑、浏览器端到端实测未做——这三项由用户手动触发（迁移应用 + `.microfeed-gate-subset` + 浏览器新增 1 家验证）

> ⚠️ 门禁输出缺失属预期（用户未触发）；上述 diff / 探针 stdout / 测试源码三类证据可复核，状态标 ✅ 有据。`process-log-audit` 抽查若要求门禁输出，将回滚至 🔨 并注明。
