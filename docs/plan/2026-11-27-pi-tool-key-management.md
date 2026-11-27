# 功能：Pi 工具密钥管理（照 AI provider 模式，tools 页填 key + 双条件注册门控）

- **状态**：规划中（方案待审，未写代码）
- **日期**：2026-11-27
- **用户诉求**（原话四问）：① 插件可在 tools 页管理；② 预留 key 字段、页面填 key、免每次改代码；③ 注册时检查「没启用 or 没填 key 不注册，启用且填了 key 才注册」；④ 指出 `pi_tool_registry` 表无 key 字段、无扩展字段。
- **拍板**：用户选「参考 AI provider 的 key 处理方式」+「先出方案文档待审」。

## 落点

- 层级：`migrations/`（加列）+ `src/server/pi/`（handler 加密、store 读写、装配门控）+ `src/pages/[adminPath]/ajax/pi/tools/`（填 key 端点）+ `src/components/admin/pi/PiToolsTab.tsx`（UI）+ `src/shared/i18n/`（文案）+ `tests/unit/`（测试）。
- 分层约束：`src/server/pi/` 只用绑定/D1/R2（KEK 走 `env.UPLOAD_SIGNING_KEY` 绑定），不 import client；React 组件只按 prop 渲染。
- 是否新增模块：否，在现有 Pi 工具体系上扩展。

## 根因（为什么有这个分叉）

用户想把「工具是否需要密钥 + 密钥值」也纳入 `/admin/pi/tools` 管理，这样未来接带 key 的工具（如 OpenWeatherMap、Tavily）不用改代码，页面填 key 即可，且注册时自动做双条件门控。

碰撞点有两处：

1. **密钥存储红线看似冲突，实则看域**：`mail-config.ts:19-20` 明定「Resend API Key 永不进 DB/UI」——但那是**邮件**模块规则；**AI provider 域走相反路径**——key 加密存 D1 表（`pi_ai_provider.api_key_cipher`，ADR-0082）。用户指定参考 provider，故采用 provider 模式（加密存表），不违反 provider 域惯例。
2. **`defineTool` 不支持自定义字段**：`ToolRegistration`（`pi-durable/dist/harness/types.d.ts:285`）只有固定字段，无法在工具定义上挂 `requiresKey`，「哪些工具需要 key」必须在外围另建映射。

## 现状事实（逐条核对真实代码）

| 事实 | 位置 |
|---|---|
| `pi_tool_registry` 表 3 列：`name`/`enabled`/`updated_at`，无 key 列 | `migrations/0225_schema_pi_tool_registry.sql:25-29` |
| 工具当前无密钥需求，`PiToolContext` 只有 `db`+`ownerUserId`，无 `env` | `src/server/pi/tools/shared.ts:40-44` |
| `installPiTools` 装配前按 `enabled=0` 名单过滤（第一级门控现成） | `src/server/pi/tools/registry.ts:250-254` |
| DO 构造有 `env`，但装配工具时未传 env | `src/server/pi/PiAssistant.ts:78,106` |
| AI provider key 加密存表 + 末四位 hint | `migrations/0208_schema_pi_provider_key_cipher.sql`、`store.ts:1929` |
| 加密 AES-GCM，KEK 取 `env.UPLOAD_SIGNING_KEY`（不新增环境变量） | `src/server/pi/key-crypto.ts:10-46` |
| 明文只在写请求体短暂出现，handler 收后立即加密，列表只回 hint | `handlers.ts:1055,1072`、`PiProviderTab.tsx:94-96` |
| 双条件门控现成判据：启用且 key 密文存在/可读，否则抛错 fail-closed | `handlers.ts:1013-1027`（`assertProviderUsable`） |
| SDK 请求前按 provider id 读密文解密到内存 | `src/server/pi/db-credential-store.ts:31-40` |

## 参考模式：AI provider 的 key 生命周期（1:1 对照）

```
页面填明文 key
   ↓ handler 收到立即 encryptProviderKey()（AES-GCM，KEK=UPLOAD_SIGNING_KEY）
D1 表存 api_key_cipher（密文 JSON 三段）+ api_key_hint（末四位）
   ↓ 列表只回 hint，明文/密文不进响应
启用时 assertProviderUsable()：密文存在且可解密，否则 500（fail-closed）
   ↓ 每次模型请求
credentialStore.read(providerId) → 查密文 → 解密到内存 → 用 key
```

## 方案（照 AI provider 1:1 搬到工具管理）

### 1. 迁移（新编号，接在 0228 之后）

`pi_tool_registry` 加两列（照 0208 形态）：

```sql
ALTER TABLE pi_tool_registry ADD COLUMN api_key_cipher TEXT;   -- AES-GCM 密文 JSON，nullable
ALTER TABLE pi_tool_registry ADD COLUMN api_key_hint TEXT;     -- 末四位提示，nullable
```

- 迁移头部须带 `SELECT 1;`（纯注释/零语句迁移会让 worker 测试的 `applyD1Migrations` 抛错）。
- `ADR-NNNN` 引用需先在 `docs/novel-cms/adr/` 建对应 ADR（编号接 0101 之后，即 0102）。
- 只加列、不回填：现有 2 行（`noteGet`/`catalogSearchBooks`）的 key 列为 NULL，不受影响。

### 2. 工具声明「哪些工具需要 key」

因 `defineTool` 无自定义字段，在 `registry.ts` 建映射（单一真源）：

```typescript
/** 需要密钥的对话工具 → 该 key 的语义名（用于 UI 提示与注册门控）。当前为空：现有工具均免密钥。 */
export const PI_TOOL_KEY_REQUIREMENTS: Readonly<Record<string, string>> = {
  // "weatherCurrent": "OPENWEATHER_API_KEY",  // 未来接带 key 源时取消注释
};
```

- 空映射 = 当前无工具需要 key，门控对现有工具零影响（向后兼容）。
- 真源一处，tools 页提示文案与注册门控都读它。

### 3. store 层（照 `readProviderKeyCipher`）

`tool-registry-store.ts` 加：

```typescript
readToolKeyCipher(db, name): Promise<string | null>   // 点查 api_key_cipher
setToolKey(db, name, cipher, hint): Promise<void>     // UPSERT 两列
```

### 4. handler（照 provider CRUD）

`agent-preset-handlers.ts` 或 tools 端点新增：

- 填 key 端点：收明文 → `encryptProviderKey(env, plaintext)` → `setToolKey(cipher, hint)`；明文不落任何持久位置。
- 列表返回：每个工具带 `apiKeyHint`（末四位）与 `needsKey`（从 `PI_TOOL_KEY_REQUIREMENTS` 查），**不返密文/明文**。
- 编辑留空 = 不换 key（照 `PiProviderTab.tsx:112`）。

### 5. 注册门控（双条件，照 `assertProviderUsable`）

`installPiTools`（`registry.ts:240-260`）装配前，对每个工具：

```
if (工具在 PI_TOOL_KEY_REQUIREMENTS 中) {
  cipher = await readToolKeyCipher(db, tool.name)
  if (cipher 为空 或 解密失败) → 跳过该工具注册（fail-closed，不抛错中断整体装配）
}
```

- 与现有「禁用跳过」（`:250-254`）并列，形成两个跳过条件：`disabled` 或 `key 缺失/不可解`。
- **缺 key 是「跳过」处理，不抛错**：provider 的 `assertProviderUsable` 抛错是因为启用动作要求明确报错；装配路径应跳过该工具、其余照常装配（避免一个工具配错拖垮全部助手）。
- 这一步需要 `env`（解密钥 KEK）：`installPiTools` 签名加 `env: ProviderKeyEnv` 参数，调用方 `PiAssistant.ts:106` 传入 `this.env`（DO 已有 env）。

### 6. UI（`PiToolsTab.tsx`）

- 需要 key 的工具行显示 key 输入框 + 末四位 hint（照 `PiProviderTab` 的 `apiKey`/`apiKeyHint` 字段）。
- 提示文案走 i18n `pi.tools.key.*`（中英两份）。

### 7. 测试

- 迁移探针：内存库加列、NULL 默认、幂等。
- store：读写 cipher/hint。
- handler：填 key 加密入库、列表只回 hint、留空不换 key。
- 装配门控：需要 key 且密文存在→注册；缺 key→跳过；密文不可解→跳过；无 key 需求的工具不受影响。

## 改动文件清单（预估 12 个）

| # | 文件 | 改动 |
|---|---|---|
| 1 | `migrations/0229_*_pi_tool_key_cipher.sql`（新） | 加两列 |
| 2 | `docs/novel-cms/adr/0102-*.md`（新） | 决策记录 |
| 3 | `src/server/pi/tools/registry.ts` | 加 `PI_TOOL_KEY_REQUIREMENTS` + 装配门控 + `installPiTools` 加 env 参数 |
| 4 | `src/server/pi/tool-registry-store.ts` | 加 `readToolKeyCipher` / `setToolKey` |
| 5 | `src/server/pi/handlers.ts`（或 tools 端点） | 填 key 端点 + 列表带 hint/needsKey |
| 6 | `src/pages/[adminPath]/ajax/pi/tools/index.ts` | 列表端点返回 hint/needsKey |
| 7 | `src/pages/[adminPath]/ajax/pi/tools/[name]/...`（新端点） | 填 key POST |
| 8 | `src/components/admin/pi/PiToolsTab.tsx` | key 输入框 + hint 回显 |
| 9 | `src/shared/i18n/zh-CN.ts` / `en.ts` | `pi.tools.key.*` 文案 |
| 10 | `src/server/pi/PiAssistant.ts` | `installPiTools` 调用传 env |
| 11 | `tests/unit/pi-tool-registry.test.ts` + 新测试 | 门控与加密用例 |
| 12 | `docs/plan/featureList.md` | 进程日志加行 |

## 待用户拍板的分叉

1. **缺 key 时「跳过」还是「抛错」**：建议跳过（一个工具配错不拖垮全部助手）；provider 的 `assertProviderUsable` 是抛错（因为那是启用动作）。两者语境不同，本方案选跳过。
2. **KEK 复用 `UPLOAD_SIGNING_KEY` 还是新增专用绑定**：建议复用（provider 先例，不新增环境变量、不需改 wrangler 配置）。
3. **当前无工具需要 key，这套是纯预留**：确认是否接受「先做基础设施、暂时没有工具用」；若想立刻验证，可把天气工具临时切到需 key 的 OpenWeatherMap（但那要用户自己申请 key）。

## 验收标准（若进入执行）

- `typecheck` 0 error；受影响测试全绿；`i18n:check` 中英对齐；迁移探针内存库验证。
- 加一个假想需要 key 的工具：缺 key 时 tools 页显示「未配置」且不注册；填 key 后显示末四位 hint 且注册成功；改密文为不可解时跳过注册。

## 完成记录（2026-11-27）

**实现状态**：三项分叉全按推荐落地（缺 key 跳过 / KEK 复用 / 接受纯预留）。实际改动文件：

| # | 文件 | 改动 |
|---|---|---|
| 1 | `migrations/0229_schema_pi_tool_key_cipher.sql` | 新建，加两列 |
| 2 | `docs/novel-cms/adr/0102-pi-tool-key-in-db.md` | 新建，Accepted |
| 3 | `src/server/pi/tool-registry-store.ts` | 加 `readToolKeyCipher`/`setToolKey`，`PiToolRegistryRow` 加 `apiKeyHint` |
| 4 | `src/server/pi/tools/registry.ts` | 加 `PI_TOOL_KEY_REQUIREMENTS` + `unusableKeyToolNames` 门控，`installPiTools` 加 env 参数 |
| 5 | `src/server/pi/agent-preset-handlers.ts` | 加 `setPiToolKeyHandler`，列表加 `needsKey`/`apiKeyHint` |
| 6 | `src/server/pi/PiAssistant.ts` | `installPiTools` 调用传 `this.env` |
| 7 | `src/pages/[adminPath]/ajax/pi/tools/[name]/key.ts` | 新建，POST 填 key 端点 |
| 8 | `src/shared/StringUtils.ts` | 加 `ajaxPiToolKey` |
| 9 | `src/components/admin/pi/PiToolsTab.tsx` | key 输入框 + hint 回显 + saveKey |
| 10 | `src/shared/i18n/zh-CN.ts` / `en.ts` | `pi.tools.key.*` 各 5 键 |
| 11 | `tests/unit/pi-tool-key.test.ts` | 新建，11 用例 |
| 12 | `tests/unit/pi-tool-registry.test.ts` / `pi-tools-registry.test.ts` | installPiTools 调用补 env 参数 |
| 13 | `tests/unit/support/pi-sqlite-db.ts` | 测试库补 0229 两列 ALTER |
| 14 | `docs/plan/featureList.md` | 加行并回写 ✅ |

**验证证据（真实输出）**：

- `typecheck`：`Result (1175 files): 0 errors 0 warnings`。
- `i18n:check`：`referenced keys 2787 / en / zh-CN 3485 / 3485 / i18n check passed`。
- 受影响测试：6 文件 **110 passed**（`pi-handlers`/`pi-agent-preset`/`pi-i18n-keys`/`pi-tool-registry`/`pi-tools-registry`/`pi-tool-key` + worker `admin-menu`/`pi-endpoints-d1`）。新增 `pi-tool-key.test.ts` 11 用例覆盖：store UPSERT、明文加密可解密、列表只回 hint、门控四场景（缺 key 跳过 / 可解注册 / 坏密文跳过 / 空映射零影响）。
- `migrations:check`：`225 migration files, contiguous from 0108 to 0229`。
- `adr:check`：`102 ADR files, 102 unique numbers`。
- `endpoints:check`：`30 handlers — 25 AppBookRequest all registered`。
- `rbac:check`：`81 个码，seed、迁移、说明都齐`。
- `ssr:check`：`86 个 .astro 文件，无违规`。
- 0229 内存库探针（`node:sqlite`）：4 项 PASS——旧 2 行新列 NULL、启停位不变、新行 UPSERT 写 key 正确、幂等覆盖。

**未做（按项目规则）**：未应用迁移到本地真库（deploy 自动应用）；未提交 git（待用户指令）。

## 相关

- `docs/pi/add-tool-onboarding.md` — 新增工具接入流程（本方案是其「带 key 工具」分支）。
- `docs/novel-cms/adr/0082-pi-provider-key-in-db.md` — provider 密钥加密存表的原始决策（本方案照抄对象）。
- `docs/plan/2026-11-26-pi-tool-registry-standalone-page.md` — 第一级全局启停的立项设计。
- `src/server/pi/key-crypto.ts` — 复用的 AES-GCM 加解密封装。
