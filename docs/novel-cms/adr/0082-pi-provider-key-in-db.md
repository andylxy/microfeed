# ADR-0082: Pi 第三方 provider 密钥加密存 D1——运行时动态新增、零部署动作

现状：`pi_ai_provider` 每行只存 Secret **名**（`api_key_ref`），密钥值在 Workers Secret。
`manage-cli/lib/config.ts:577-607` 的 `requiredSecrets()` 是硬编码白名单，当前只有
`PI_SENSENOVA_API_KEY` 一个。新增任何 provider 必须三步：改白名单 1 行 → 重新生成
`wrangler.jsonc`（`generateWranglerConfig` 把白名单写进 `secrets.required`，实例
`wrangler.jsonc:39`）→ 本地 `.dev.vars` / 生产 `wrangler secret put` 填值。

根因：Workers 的 env/secret 绑定在**部署期静态确定**，运行时无法注册新绑定名。
SDK 取 key 有两条路（`node_modules/@earendil-works/pi-ai/dist`）：

- `auth/context.js:19-24` 默认 `defaultProviderAuthContext().env()` 从 `process.env` 读；
  项目未注入自定义 authContext（`createModels()` 无参、`PiHarness` 不注入、
  `callWithFallback.invoke` 不传 `overrides.env`）。所以现在 key 是 SDK 从
  `process.env[apiKeyRef]` 读到的（nodejs_compat 把 secrets 映射到 process.env）。
- `auth/helpers.js:18-20` `envApiKeyAuth.resolve` 里 `if (credential?.key) return
  {apiKey: credential.key}` —— **credential 优先于 env**。
  `models.d.ts:214-221` `createModels({credentials})` 接受 CredentialStore，
  `read(providerId)` 返回 `{type:'api_key', key}`（`auth/types.d.ts:57-62`）。

- 状态：Accepted（2026-11-19 拍板，尚未实施）
- 关联：ADR-0077（Pi 数据载体）、ADR-0079（provider 全局化）、ADR-0080（物理删除）、ADR-0081（双 transport，互不冲突）
- 依据：`src/server/cloud-usage/secret-crypto.ts`、`token-store.ts`、`src/server/webhooks/crypto.ts`（AES-GCM 现状）；
  `node_modules/@earendil-works/pi-ai/dist/auth/{helpers.js:18-26,context.js:19-24,types.d.ts:57-62}`、
  `models.d.ts:214-221`；`manage-cli/lib/config.ts:577-607`、`generateWranglerConfig` L758-824

## 决策

1. **D1 密钥值加密存 D1，不走 Workers Secret**。在 `pi_ai_provider` 增加密文字段
   （`api_key_cipher`）与提示字段（`api_key_hint`，末四位）；明文不落库、不进日志、
   不进响应。`api_key_ref` 字段保留但降级为兼容字段——新方案不再要求它对应一个
   已登记的 Secret。
2. **D2 复用项目现成加密范式，不造轮子**。加密走 `secret-crypto.ts` 的
   `encryptSecret`/`decryptSecret`（转发 `webhooks/crypto.ts` 的 AES-GCM）；KEK 用
   `UPLOAD_SIGNING_KEY`——它已在 `requiredSecrets()` 常驻，`token-store.ts` 存
   Cloudflare Token 用的就是它，本决策**不新增任何环境变量**。
3. **D3 通过 SDK 原生 CredentialStore 注入，不改 SDK、不改每条 provider 的 auth 装配**。
   实现一个基于 D1 的 `CredentialStore`：`read(providerId)` 查该行密文 → 用 KEK 解密 →
   返回 `{type:'api_key', key}`；传给 `buildModels` 的 `createModels({credentials})`
   （`providers.ts:137`）。provider 仍用 `envApiKeyAuth`，靠 `credential.key` 优先级
   绕过 env 读取。配对仍按 provider 行 id（`read(providerId)`），不串。
4. **D4 写入路径加密、读取路径只回 hint**。新增/更新 provider 时的明文 key 经
   `encryptSecret` 后写入；`listPiAiProvidersHandler` 等只读接口只返回
   `api_key_hint`，不返回密文/明文。缺 key 行、解密失败行 fail-closed：**该行不进
   registry、不把空/坏 key 发给上游**；`buildModels` 装配时跳过坏行（与
   `listModelChoices` 过滤口径一致），不打挂整 registry（Workers AI 默认与其余正常行
   仍可用）；`CredentialStore.read` 对坏密文抛 `providerConfigInvalid`，不静默降级。
5. **D5 同一家的多个模型 = 多行，名称与请求 ID 严格分离**。
   `pi_ai_provider` 一行 = 一家的一个模型（`model_id` 是发给上游 API 的真实 ID）。
   同一家 3 个模型建 3 行，共用 base_url、各自独立的 key 密文、不同 `model_id`、
   不同 `priority`；本决策不引入跨行共享 key 引用（无触发条件，YAGNI）。
   - **显示名**用 `name`（`PiModelOption.label`），下拉里给用户看的文字，可随意改中文别名；
   - **请求 ID**用 `modelId`（`PiModelOption.id`），原样发给提供商，**禁止在 ID 上附加名称**。
   链路无损：`providers.ts:175` 装配 `Model.name = row.modelId`（请求 ID），
   `providers.ts:201` 下拉 `{provider: 行id, id: row.modelId, label: row.name||row.id}`，
   `PiChatTab.tsx:63-69` 选项键 = `provider\0id`，`model.ts` 提交 `{provider,id}` 经
   `resolveModelChoice` 校验后 `stub.setModel`，最终 `modelTargets` 按 `modelId` 精确匹配。
   所以改 `name` 不影响请求 ID，提供商不会因别名拒绝。
6. **D6 与 ADR-0081 互不冲突**。ADR-0081 管 Workers AI 的 transport 选择（本地 REST /
   生产 binding），判据是 `PI_CLOUDFLARE_API_TOKEN`；本 ADR 管第三方 provider 的 key
   存储，判据是 D1 密文行。两者字段、装配点、判据三者全分离，改任一方不影响另一方。
7. **D7 snapshot 语义随之变化，需同步改注释**。现 `manage-cli/lib/snapshot.ts:256-262`
   把 `pi_ai_provider` 排除，理由是「`api_key_ref` 指向本部署自己的 Worker secret」。
   D1=加密存库后该理由消失：`ext_cloud_usage_token`（同样 AES-GCM + `UPLOAD_SIGNING_KEY`）
   也在同一排除清单里，因为密文只在持有同一 KEK 的部署可解。本决策维持排除结论，
   但理由改为「密文绑定本部署 `UPLOAD_SIGNING_KEY`，跨部署恢复不可解」，
   并同步改该注释——不改表清单本身（快照行为零变化）。

## 被否选项

- **A 现状白名单**：每加一家都要改代码 + 重新部署，与"动态"诉求冲突。
- **B 白名单配置化**：把白名单改为从实例配置读数组——新增仍要重新生成配置 + 配 secret，
  不是零部署。
- **C 单一 JSON Secret**：所有 key 塞一个 Secret 存 JSON。新增只改值，但要自造 auth
  解析层、偏离 SDK 原生 credential 路径，且仍需改 secret（部署动作）。
- **明文存 DB**：拒绝。D1 备份/导出会泄露密钥；项目已有 AES-GCM 设施，无理由明文。

## 风险与缓解

| 风险 | 缓解 |
|---|---|
| KEK（`UPLOAD_SIGNING_KEY`）轮换后存量密文解不开 | 复用 `token-store` 已有的 `unreadable` 三态处理；提供重加密路径（读旧 KEK 解、写新 KEK 密） |
| D1 备份含密文 | 密文不可直接读是加密的目的；备份访问按现有 D1 权限管控 |
| 解密后明文在 SDK 内存 | 与 `token-store` 同级；禁止写日志/响应/持久化，状态接口只回 hint |
| `api_key_ref` 兼容字段语义变化 | 保留列不删；新逻辑不依赖它，旧行继续可读，迁移期两种来源并存 |

## 数据完整性 / 异常场景量化核准（2026-11-19，逐条穷尽）

> 判定口径：每个场景给**触发条件 + 可观测数字 + 系统行为**。
> 「可以 / 不可以 / 有条件可以」三档；无数字的定性表述一律不算核准。
> 实测基线（本地实例 `ctwh-881019-xyz`，只读探针，2026-11-19 11:09）：
> `pi_ai_provider` **23 列**、**1 行**（`id=snv68fl`、`priority=100`、`enabled=1`）、
> `api_key_ref` 长度 **20 字符**；迁移已应用至 **0206**，新迁移编号 **0208**。

### A. 存储与加密（4 项）

| # | 场景 | 触发条件 | 量化事实 | 结论 / 行为 |
|---|---|---|---|---|
| A1 | 密文字段为空 | 新建行未传 key / 迁移后旧行 cipher = NULL | 旧行数实测 **1**；迁移把该行 cipher 置 NULL，hint 置 `""` | **有条件可以**：旧行保留但装配时 `providerDefect` 判 `key_cipher_missing`，`buildModels` **跳过该行**（不进 registry、走不到请求），Workers AI 与其余行仍可用；UI 显示「需重填 key」 |
| A2 | 密文格式非法 | `api_key_cipher` 非 JSON / `version≠1` / 缺 `iv` | 合法密文 JSON **3 段** `{ciphertext,iv,version}`，`version=1`、`iv=12` 字节、tag **16** 字节；样例密文 **96 字节** | **不可以静默通过**：`decryptProviderKey` 抛 `unsupportedSecretFormat`，`CredentialStore.read` 转 `providerConfigInvalid`；`buildModels` **跳过该行**不打挂整 registry，不把坏 key 发上游 |
| A3 | KEK 缺失 | `env.UPLOAD_SIGNING_KEY` 为空 | 该键在 `requiredSecrets()` 常驻，**1** 个部署绑定 | **不可以**：`token-store.ts:66-70` 同口径抛 `missingEncryptionKey`，写路径拒绝、不写半条记录 |
| A4 | KEK 轮换 | 部署 KEK 与新值不同 | 存量密文行数 = 当时 provider 行数（实测 **1**） | **有条件可以**：需对全部 N 行逐一「旧 KEK 解密→新 KEK 加密」重写；未重写的 N 行按 A2 跳过该行 |

### B. 读取与配对（4 项）

| # | 场景 | 触发条件 | 量化事实 | 结论 / 行为 |
|---|---|---|---|---|
| B1 | 按 id 配对串号 | 下拉选中 `(provider, id)` | `CredentialStore.read(providerId)` 主键点查 **1 行**；选项键 `provider + "\0" + id` 共 **2** 段、`\0` **1** 字节分隔 | **可以**：provider 行 id 唯一，读路径 `WHERE id = ?` 命中 **1** 行，不串 |
| B2 | 同一家多模型共 key | 同 base_url 建 **3** 行 | 每行独立 cipher、独立 `model_id`（≤**200** 字符）、priority **1–999**；实测单行 priority=100 | **可以**：3 行 = 3 份 key；改第 1 行 cipher 不影响第 2/3 行；`dedupeProviders` 按 `(base_url, model_id)` 去重，3 个不同 id 全保留 |
| B3 | 解密失败 | key 被人工改坏 / 密钥错 | AES-GCM 认证失败（tag **16** 字节不匹配）→ 抛异常 | **不可以静默降级**：`CredentialStore.read` 抛 `providerConfigInvalid`，`buildModels` 跳过该行，不返回空 key 给上游 |
| B4 | 名称污染请求 ID | 用户把别名写进 `name` | `name` ≤**100** 字符；`modelId` ≤**200** 字符；装配 `Model.name = row.modelId`（providers.ts:175） | **可以**：请求体 `model` 恒取 `row.modelId`；别名只进 `label`（display）；只有把别名填进 `modelId` 才会被上游拒 |

### C. 写入与并发（4 项）

| # | 场景 | 触发条件 | 量化事实 | 结论 / 行为 |
|---|---|---|---|---|
| C1 | 明文误存 | 请求体多传 `apiKey` 字段 | `piAiProviderCreateSchema`（Pi.ts:530）现为 `.strict()`；新方案须移除对 apiKey 的拒绝并显式声明 1 个字段 | **有条件可以**：只能加**1 个** `apiKey` 字段且服务端立即加密；其余字段名（`secret`/`key`）仍被 strict 拒绝 |
| C2 | 并发改同一行 | 两个请求同时 `updateAiProvider` 换 key | `CredentialStore.modify` 要求「每 provider id 串行化 + 跨进程互斥」（types.d.ts:69-76） | **有条件可以**：本项目 key 写入走 provider CRUD 而非 `modify`，须在写路径加同 id 串行；本次方案**不实现** `modify` 的跨进程锁，需单列 TODO |
| C3 | 停用后 key 残留 | `enabled=0` 但 cipher 仍在 | 表实测 enabled 取值 **0/1**；停用 SQL 只改 `enabled`、`updated_at`（store.ts:1271-1273） | **可以**：行仍在、key 密文仍在；`listAiProviders(enabledOnly:true)` 过滤后不装配，请求 **0** 次；符合"停用可逆" |
| C4 | 物理删行 | `deleteAiProvider` | 迁移 0207 物理删除，表 **23 列无 deleted_at**；删行同时删除该行 cipher | **可以**：密钥随行物理消失；无软删残留（ADR-0080 对齐） |

### D. 部署与恢复（3 项）

| # | 场景 | 触发条件 | 量化事实 | 结论 / 行为 |
|---|---|---|---|---|
| D1 | 快照跨部署恢复 | 从 A 部署快照恢复到 B 部署 | `snapshot.ts:256-262` 排除 `pi_ai_provider`，排除表共 **4** 张（含本表） | **不可以**：恢复后 provider 行数 = **0**（本表从不进快照）；需在 B 手动重建 N 行 + 密文 key（N≥1 时手工录入），但**不再**需要 `wrangler secret put` |
| D2 | 新 provider 不需部署 | 运行时 INSERT 1 行 | 改配置行数 **0**、重新生成 wrangler **0** 次、secret put **0** 次 | **可以**：`buildModels` 每次 harness 打开现查库；新增行在下次请求即生效（无重启、无 redeploy） |
| D3 | 与 ADR-0081 叠加 | 本地 Default Workers AI + 第三方 key 存 DB | 两套判据字段 **2** 个互不重叠：`PI_CLOUDFLARE_API_TOKEN`（本地 REST）vs `api_key_cipher`（第三方） | **可以**：第三方 key 读取不经过 `createAI` transport，不改 ADR-0081 两装配点 |

### 未决项（不模糊列出）

1. **C2 并发锁**：本次不实现跨进程互斥。理由：key 写入频率实测 **0 次/日常运行**（仅配置变更时写），冲突窗口小；若后续支持 UI 高频改 key，需补锁。
2. **A4 KEK 轮换**：提供重加密脚本/命令是**本 plan 未包含**的工作，需单独排期；未排期前 KEK 轮换 = 全部 provider 需人工重填 key。
