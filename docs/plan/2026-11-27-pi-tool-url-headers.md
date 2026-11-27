# 功能：Pi 工具外置配置（url + 自定义 header，接 key 管理之后）

- **状态**：✅ 已完成（2026-11-27 实现，方案② + 分叉 C + ext1-10 兜底，见「完成记录」）
- **日期**：2026-11-27
- **用户诉求**（原话）：「那还有插件请求 url，以及额外添加的请求头，不能写在代码呀。」
- **前置**：本功能是 `docs/plan/2026-11-27-pi-tool-key-management.md`（已实现）的自然延伸——0229 只把「密钥」外置了，url / header 是另外两类同样不该硬编码的配置。
- **拍板**：方向已选 **方案② 分两类 + 声明门控**；url/header 走**专用列**，同时给 `pi_tool_registry` 补 **ext1-10 通用兜底槽**（用户 2026-11-27 拍板：专用列语义清晰 + ext 槽兜底「未预见配置」，两者并行）。本文档把方案展开到可执行粒度，**未写代码，待「进入执行」**。

## 落点

- 层级：`migrations/`（加列）+ `src/server/pi/`（store 读写、装配门控、handler）+ `src/pages/[adminPath]/ajax/pi/tools/`（端点）+ `src/components/admin/pi/PiToolsTab.tsx`（UI）+ `src/shared/i18n/`（文案）+ `tests/unit/`（测试）。
- 分层约束：`src/server/pi/` 只用绑定/D1/R2，KEK 走 `env.UPLOAD_SIGNING_KEY`，不 import client；React 只按 prop 渲染。
- 是否新增模块：否，在现有 Pi 工具配置体系（0225 表 + 0229 key 列）上继续扩展。

## 根因（为什么有这个分叉）

用户要求工具的**请求 url** 和**自定义请求头**也像 key 一样外置到 `/admin/pi/tools`，不在代码里写死。

碰撞点三处：

1. **url 和 header 的敏感度不同，不能一刀切密文**：provider 域的成熟先例是**分两类**——`pi_ai_provider.base_url` 是 `TEXT NOT NULL` **明文列**（`migrations/0205:192`，注释原文「禁止存 URL/Key 明文；base_url 仅 https（防 SSRF，校验在 providers.ts）」），而 key 走 `api_key_cipher` 密文（ADR-0082）。url 本身不是机密、且要参与 SSRF 的 https 校验（密文看不到就校验不了），故 url 明文；header 常带 `Authorization`/token 这类机密，故 header 密文（照 key 模式）。这正是「方案②分两类」的由来。
2. **`defineTool` 无自定义字段**：同 key 管理的碰撞点 2——`ToolRegistration`（`pi-durable/dist/harness/types.d.ts:285`）不支持在工具定义上挂「我需要 url / header」，必须在外围建映射。
3. **向后兼容硬碰撞（方案②特有，见 §待拍板）**：方案②的「声明门控」是「声明了要 url/header 但库里没填 → 跳过该工具」。可天气工具 url 现在硬编码在 `weather/current.ts:19`，库里必然没填 `base_url`——一上严格门控，天气工具立刻从全站消失。

## 现状事实（逐条核对真实代码）

| 事实 | 位置 |
|---|---|
| `pi_tool_registry` 现有 5 列：`name`/`enabled`/`updated_at`/`api_key_cipher`/`api_key_hint`，无 url/header 列 | `migrations/0225:25-29` + `migrations/0229` |
| 天气工具 url 硬编码常量，未走库 | `src/server/pi/tools/weather/current.ts:19` `OPEN_METEO_ENDPOINT` |
| 全站 22 个对话工具，无一用自定义 header | `grep headers:/Authorization/Bearer src/server/pi/tools/` 零命中 |
| provider `base_url` 明文列 + https 校验 | `migrations/0205:192`、`providers.ts:114` |
| url SSRF 校验函数是**共享导出**，工具可直接复用 | `src/shared/Pi.ts:1045` `isSafePiProviderUrl` |
| header 密文可照用的加解密封装 | `src/server/pi/key-crypto.ts:42,55` `encryptProviderKey`/`decryptProviderKey`/`providerKeyHint` |
| key 门控判据（写入拦新错 / 装配容旧错）双检查范式 | `providers.ts:112` `providerDefect` |
| 装配门控现有两个跳过条件：`disabled` 或 key 缺失/不可解 | `src/server/pi/tools/registry.ts` `installPiTools` |
| key 需求映射当前为空对象 | `registry.ts` `PI_TOOL_KEY_REQUIREMENTS` |

## 方案（方案② 展开：url 明文 + header 密文 + 声明门控）

### 1. 迁移（新编号 0230，接 0229 之后）

`pi_tool_registry` 加 12 列 = **2 个配置专用列** + **ext1-10 通用兜底槽**（用户 2026-11-27 拍板：专用列语义清晰 + ext 槽兜底「未预见配置」）：

```sql
-- 2 个配置专用列：url 明文、header 值密文（照 provider base_url + key 双模式）
ALTER TABLE pi_tool_registry ADD COLUMN base_url TEXT;          -- 明文，仅 https（复用 isSafePiProviderUrl 校验）
ALTER TABLE pi_tool_registry ADD COLUMN headers_cipher TEXT;    -- AES-GCM 密文 JSON（名字即键），nullable

-- 通用兜底槽：照 0205 范式（ext1~ext10 预留），供「未预见配置」使用
ALTER TABLE pi_tool_registry ADD COLUMN ext1 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext2 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext3 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext4 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext5 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext6 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext7 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext8 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext9 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext10 TEXT;
```

- 迁移头部带 `SELECT 1;`（零语句迁移会让 worker 测试 `applyD1Migrations` 抛错）。
- 引用 `ADR-0103`（编号接 0102 之后），需先在 `docs/novel-cms/adr/` 建 ADR。
- 只加列不回填，存量行 12 列均 NULL。
- **ext 槽使用约定（防裸槽误用，写入 ADR-0103）**：
  - ext 槽**只兜「未预见配置」**；已知配置（key/url/header）一律走专用列，**禁**塞 ext 槽——语义清晰 + 可回滚，不因有 ext 就退化为「什么都能塞」。
  - 用某个 ext 槽前，**必须**先在 ADR-0103 追加一行记录「extN = 什么用途」，再写代码；禁未记录就占用。
  - ext 槽是 TEXT 裸槽，**不建索引**、不参与装配门控（门控只认专用列 + `PI_TOOL_CONFIG_REQUIREMENTS`）。
- **header 名字从哪来**：`headers_cipher` 就是 `{名字: 单值密文}` JSON，键即名字，回显时读键即可。首版另加过一列 `headers_hint` 存明文名字清单，第二轮 code-review 判定为「同一事实两处存」而删掉（迁移由 13 列改 12 列）：派生值只留一处来源，顺带消掉「坏 hint 回落空数组」的容错分支。key 的末四位 hint 则必须存——那是明文摘要，不解密算不出来。

### 2. 工具声明「需要哪些外置配置」（单一真源映射）

把现有 `PI_TOOL_KEY_REQUIREMENTS` 扩展为统一的需求映射：

```typescript
/** 每个工具声明需要哪几类外置配置；未列出的工具不参与对应门控。 */
export const PI_TOOL_CONFIG_REQUIREMENTS: Readonly<Record<string, {
  key?: string;      // 需要密钥（沿用 0229 的语义）
  url?: boolean;     // 需要 base_url
  headers?: boolean; // 需要自定义 headers
}>> = {
  // 见 §待拍板：weatherCurrent 是否作为 url 的首个消费者
};
```

- 真源一处，UI 提示与装配门控都读它。
- 空映射 = 当前无工具声明 url/header 需求，门控对现有工具零影响（向后兼容）——**但这正是分叉所在，见 §待拍板**。

### 3. store 层（`tool-registry-store.ts`）

```typescript
readToolBaseUrl(db, name): Promise<string | null>                       // 点查 base_url
setToolBaseUrl(db, name, url): Promise<void>                            // UPSERT，只改 base_url 列
readToolHeadersCipher(db, name): Promise<{cipher: string; hint: string} | null>
setToolHeaders(db, name, cipher, hint): Promise<void>                   // UPSERT 两列
```

（照现有 `readToolKeyCipher`/`setToolKey` 形态。）

### 4. handler + 端点

- 填 url 端点：收 url → `isSafePiProviderUrl` 校验（非 https 拒绝）→ `setToolBaseUrl`。
- 填 headers 端点：收 `{headers, remove}` → 值 `encryptProviderKey(env, ...)` 加密、与库中已存的那组合并（未提交的名字原样保留，`remove` 里的删掉）→ `setToolHeaders(cipher)`；明文值不落任何持久位置。
- 列表返回：每工具带 `needsUrl`/`baseUrl`（明文可回显）/`headersMode`/`headersNames`（名字数组），**不返 header 值密文或明文**。
- 空串一律 400（写端点不做「空 = 不改」的隐式语义，管理页留空时不发请求）。

### 5. 装配门控（`installPiTools`）

装配前对每个工具，按 `PI_TOOL_CONFIG_REQUIREMENTS` 逐类检查：

```
跳过条件（任一命中即跳过该工具，不抛错中断整体）：
  disabled
  || (声明要 key     && key 密文缺失/不可解)      // 已实现
  || (声明要 url     && base_url 缺失/非 https)    // 新增
  || (声明要 headers && headers 密文缺失/不可解)   // 新增
```

- **缺配置是「跳过」不是「抛错」**：一个工具配错不拖垮全部助手（同 key 管理的拍板）。
- url 解密不需要（明文），但要做 `isSafePiProviderUrl` 复查（容旧错）；header 解密需 `env`，`installPiTools` 已有 `env` 参数（0229 加的），直接复用。

### 6. 工具内消费（怎么用上外置 url/header）

以天气工具为例，`execute` 里把硬编码 `OPEN_METEO_ENDPOINT` 换成「读库 base_url，回落代码默认」：

```typescript
const endpoint = (await readToolBaseUrl(db, "weatherCurrent")) ?? OPEN_METEO_ENDPOINT;
```

header 同理：`readToolHeadersCipher` → 解密 → 拼进 `fetch` 的 `headers`。

### 7. UI（`PiToolsTab.tsx`）

- 工具详情页按 `needsUrl`/`needsHeaders` 分区显示：url 输入框（明文回显）+ headers 编辑（名字明文、值密文，回显名字清单）。
- 文案走 i18n `pi.tools.config.*`（中英两份）。

### 8. 测试

- 迁移探针：内存库加三列、NULL 默认、幂等。
- store：url 读写、headers cipher/hint 读写。
- handler：填 url 非 https 拒绝、填 headers 加密入库、列表只回 url + header 名字。
- 装配门控：声明 url 且 base_url 存在→注册；缺 base_url→跳过；headers 缺失/坏密文→跳过；未声明工具零影响。
- 工具消费：天气工具读库 url 回落默认、拼 header。

## 改动文件清单（预估，随 §待拍板 浮动）

| # | 文件 | 改动 |
|---|---|---|
| 1 | `migrations/0230_*_pi_tool_url_headers.sql`（新） | 加 13 列（3 专用 + ext1-10 兜底） |
| 2 | `docs/novel-cms/adr/0103-*.md`（新） | 决策记录 |
| 3 | `src/server/pi/tools/registry.ts` | 加 `PI_TOOL_CONFIG_REQUIREMENTS` + 扩展门控 |
| 4 | `src/server/pi/tool-registry-store.ts` | 加 url/headers 读写 |
| 5 | `src/server/pi/agent-preset-handlers.ts` | 填 url/headers handler + 列表带字段 |
| 6-7 | `src/pages/[adminPath]/ajax/pi/tools/[name]/url.ts` / `headers.ts`（新） | POST 端点 |
| 8 | `src/shared/StringUtils.ts` | 加端点 path |
| 9 | `src/components/admin/pi/PiToolsTab.tsx` | url/headers 输入 + 回显 |
| 10 | `src/shared/i18n/zh-CN.ts` / `en.ts` | `pi.tools.config.*` |
| 11 | `tests/unit/pi-tool-config.test.ts`（新）+ 受影响测试 | 门控/加密/消费用例 |
| 12 | `tests/unit/support/pi-sqlite-db.ts` | 测试库补 0230 三列 |
| 13 | `docs/plan/featureList.md` | 进程日志加行 |
| +  | `src/server/pi/tools/weather/current.ts` | 仅当 §待拍板 选 B/C 时改 |

## 新分叉（方案②特有）——已拍板选 C（2026-11-27）

**分叉本质**：方案②的「声明门控」= 「声明了要 url 但库里没填 → 跳过该工具」。那**天气工具要不要在升级当天就成为 url 的首个消费者**？这决定改动量与升级平滑度，三个选项：

**分叉本质**：方案②的「声明门控」= 「声明了要 url 但库里没填 → 跳过该工具」。那**天气工具要不要在升级当天就成为 url 的首个消费者**？这决定改动量与升级平滑度，三个选项：

| 选项 | 做法 | 改动文件 | 升级影响 | 立竿见影 |
|---|---|---|---|---|
| **A 纯铺路** | 加三列 + 建 `PI_TOOL_CONFIG_REQUIREMENTS`，但**映射留空**；不改天气工具 | ~7 | 零（无消费者，现有工具照常） | ❌ 做完没工具用，纯预留 |
| **B 天气首个消费者 + 严格门控** | 映射里写 `weatherCurrent: {url:true}`；天气工具读库 url **无回落**；升级当天 base_url 为空 → **天气工具消失**，直到管理员在 UI 填 base_url | ~11 | ⚠️ 升级后天气工具不可用，需手动填 url 才恢复 | ✅ 立刻可验证 |
| **C 天气首个消费者 + url 回落（推荐）** | 映射写 `weatherCurrent:{url:true}`；天气工具读库 url **回落 `OPEN_METEO_ENDPOINT` 默认**；门控对 url 取「回落默认」策略，仅 key/header 维持严格跳过 | ~11 | 零（读不到库 url 就用代码默认，天气照常） | ✅ 立刻可验证，且升级平滑 |

**建议 C**，理由：

- **语义诚实**：url 有「公开默认值」可言（天气源默认 Open-Meteo），回落默认合理；而 key/header 是机密、没有「默认值」概念，必须严格跳过。三类配置的敏感度本就不同，门控强度应区别对待——**url 宽（回落）、key/header 严（跳过）**。
- **升级平滑**：C 不破坏现有天气功能，管理员想换源时在 UI 填 base_url 即时生效、不改代码，正是你「不能写在代码」的诉求；不填也照常跑。
- **代价**：门控强度不一致（url 宽、key/header 严），需在 ADR 写清为什么 url 例外，避免后人误以为漏做。

**若你选 A**：最省事、零风险，但做完是纯预留（和 key 当初一样），没有工具立刻用上。
**若你选 B**：门控最纯粹（三类全严格），但升级当天天气工具会消失，需手动填 url 才恢复——不推荐，破坏性升级。

**✅ 拍板结果（2026-11-27）：选 C。** 门控强度按配置敏感度区别对待：**url 宽（回落代码默认）、key/header 严（缺则跳过）**。理由见上。落地时须在 ADR-0103 写清「url 为何例外」，避免后人误读为漏做。

## C 落地执行清单（已拍板，待「进入执行」）

装配门控按配置敏感度分流（`installPiTools`）：

```
跳过该工具的条件（任一命中即跳过，不抛错）：
  disabled
  || (声明要 key     && key 密文缺失/不可解)         // 严格，已实现（0229）
  || (声明要 headers && headers 密文缺失/不可解)      // 严格，新增
// url 不进「跳过」条件——声明要 url 但库里没填 → 工具照常注册，
//   工具内 execute 读 base_url，读到就用、读不到回落代码默认值（宽）。
// base_url 若填了但非 https，仍跳过（SSRF 红线，不回落）。
```

工具内消费（天气工具 `weather/current.ts`）：

```typescript
// 读库 base_url，回落硬编码默认；非法 url 已被门控拦，此处只处理空。
const endpoint = (await readToolBaseUrl(db, "weatherCurrent")) ?? OPEN_METEO_ENDPOINT;
// headers：声明要才读；解密后拼进 fetch headers，解密失败已按门控跳过、此处不触达。
```

执行顺序（进入执行后）：

1. 建 ADR-0103（三类配置敏感度分流 + url 为何例外 + ext 槽使用约定）。
2. 迁移 0230 加 13 列（3 专用 + ext1-10，带 `SELECT 1;`）。
3. store 加 url/headers 读写四函数。
4. registry 加 `PI_TOOL_CONFIG_REQUIREMENTS`（写 `weatherCurrent:{url:true}`）+ 扩展门控（url 宽、key/header 严）。
5. handler + 两个 POST 端点（url / headers）+ StringUtils。
6. 天气工具改读库 url 回落默认。
7. UI url/headers 输入 + i18n。
8. 测试（迁移探针含 ext 槽 NULL/幂等 / store / handler / 门控 url宽-key严 / 天气消费回落）+ 测试库补 0230 全部 13 列。
9. featureList 加行，门禁全绿后交确认、回写状态。

## 验收标准（若进入执行）

- `typecheck` 0 error；受影响测试全绿；`i18n:check` 中英对齐；迁移探针内存库验证。
- 天气工具：UI 填 base_url 后请求走新 url；填 header 后请求带上该 header；不填时回落默认 url（C）。
- 门控：声明 url 且 base_url 存在→注册；base_url 为空→注册但回落默认（C 宽）；base_url 非 https→跳过；声明 headers 缺失/坏密文→跳过；未声明工具零影响。

## 相关

- `docs/plan/2026-11-27-pi-tool-key-management.md` — 前置：key 外置（已实现，本功能照其模式扩展）。
- `docs/novel-cms/adr/0082-pi-provider-key-in-db.md` — provider key 加密存表。
- `docs/novel-cms/adr/0102-pi-tool-key-in-db.md` — 工具 key 加密存表（本功能的前一环）。
- `src/shared/Pi.ts:1045` `isSafePiProviderUrl` — 复用的 url SSRF 校验。
- `src/server/pi/key-crypto.ts` — 复用的 AES-GCM 加解密（header 值照用）。

## 完成记录（2026-11-27）

**实现状态**：方案② 分两类 + 分叉选 C（天气首个消费者 + url 回落）+ ext1-10 兜底槽，全按拍板落地。实际改动文件：

| # | 文件 | 改动 |
|---|---|---|
| 1 | `migrations/0230_schema_pi_tool_url_headers.sql` | 新建，加 12 列（2 专用 + ext1-10） |
| 2 | `docs/novel-cms/adr/0103-pi-tool-url-headers.md` | 新建，Accepted |
| 3 | `src/server/pi/tools/registry.ts` | `PI_TOOL_KEY_REQUIREMENTS` 扩展为 `PI_TOOL_CONFIG_REQUIREMENTS`（三类）+ `unusableConfigToolNames` 门控分流（url 宽 / key·header 严）+ `installPiTools` 过滤改名 |
| 4 | `src/server/pi/tool-registry-store.ts` | `PiToolRegistryRow` 加 `baseUrl`/`headersNames`（后者从 `headers_cipher` 的键派生）；`listToolRegistry` SELECT 加列；加 `readToolBaseUrl`/`setToolBaseUrl`/`readToolHeadersCipher`/`setToolHeaders`/`decryptToolHeaders`/`readToolRequestHeaders` |
| 5 | `src/server/pi/agent-preset-handlers.ts` | 加 `setPiToolUrlHandler`/`setPiToolHeadersHandler`（合并写 + `remove`）；`listPiToolsHandler` 加 `needsUrl`/`baseUrl`/`headersMode`/`headersNames`/`hasExternalConfig`；key 判断改走 `PI_TOOL_CONFIG_REQUIREMENTS` |
| 6 | `src/pages/[adminPath]/ajax/pi/tools/[name]/url.ts`（新） | POST 填 url 端点 |
| 7 | `src/pages/[adminPath]/ajax/pi/tools/[name]/headers.ts`（新） | POST 填 headers 端点 |
| 8 | `src/shared/StringUtils.ts` | 加 `ajaxPiToolUrl`/`ajaxPiToolHeaders` |
| 9 | `src/components/admin/pi/PiToolsTab.tsx` | `PiToolEntry` 加 4 字段；`saveUrl`/`saveHeaders` 回调；`ToolDetail` 加 url/headers 分区 |
| 10 | `src/shared/i18n/zh-CN.ts` / `en.ts` | `pi.tools.config.*` 各 8 键 |
| 11 | `src/server/pi/tools/weather/current.ts` | builder 解构 db，execute 读 `base_url` 回落 `OPEN_METEO_ENDPOINT` |
| 12 | `tests/unit/pi-tool-config.test.ts` | 新建，26 用例（含合并写 / remove / 派生名字 / 表列集） |
| 13 | `tests/unit/pi-tool-key.test.ts` | 改用 `PI_TOOL_CONFIG_REQUIREMENTS` |
| 14 | `tests/unit/support/pi-sqlite-db.ts` | 测试库补 0230 十二列 ALTER |
| 15 | `docs/plan/featureList.md` | 加行并回写 ✅ |

**验证证据（真实输出）**：

- `typecheck`：`Result (1180 files): 0 errors 0 warnings 23 hints`。
- `i18n:check`：`referenced keys 2806 / en / zh-CN 3505 / 3505 / i18n check passed`。
- 受影响测试：新 `pi-tool-config.test.ts` **26 用例**（store 读写 / handler 校验加密 / 合并写与 remove / 列表下发字段 / 门控 url宽·headers 分强度 六场景 / 表列集 / 未声明零影响）+ `pi-tool-key.test.ts` 11 + pi 相关 7 文件合计 **136 passed**。
- `migrations:check`：`226 migration files, contiguous from 0108 to 0230`。
- `adr:check`：`104 ADR files, 104 unique numbers`。
- `endpoints:check`：`30 handlers — 25 AppBookRequest all registered`。
- `ssr:check`：`86 个 .astro 文件，无违规`。
- 工具表列集：`PRAGMA table_info(pi_tool_registry)` = **17 列**（0225 基础 3 + 0229 的 2 + 0230 的 12），由 `pi-tool-config.test.ts` 逐列名对比校验，测试库漏 ALTER 即红。
- `gate:subset`：**7 PASS / 0 FAIL**。

**未做（按项目规则）**：未应用迁移到本地真库（deploy 自动应用）；未提交 git（待用户指令）。

## 补充记录（2026-11-27 code-review 修订）

`code-review`（固定点 `fe03135`）查出首版实现有一处**规格级缺口**和三条次要缺陷，用户拍板「方案 A：headers 声明二分」后修复：

| # | 问题 | 修法 |
|---|---|---|
| 1 | **header 能力生产不可达**：`headers_cipher` 只有写与门控读，无任何 `execute` 解密拼 `fetch`；`headers?: boolean` 一种取值兼「支持」与「必需」，没有工具敢声明 → `/ajax/pi/tools/[name]/headers` 恒 400、UI 分区永不渲染。违反本 plan `:132`/`:207`/验收 `:225` | `headers` 改 `"optional" \| "required"`：optional 缺→注册、坏→跳过；required 缺或坏→跳过。`PiToolContext` 加 `env`；store 加 `readToolRequestHeaders` 逐值解密；天气工具 `fetch(url, {headers})` 真正消费；`new URL` 拼参避免 base_url 自带 query 时出两个 `?` |
| 2 | **UI 标签错位 + 裸 JSON**：url 分区复用 `pi.tools.keyKeepHint`（显示「已配置密钥」）；`headersHint` 直接渲染 `["X-Api-Key"]` | 新增 i18n 键 `urlKeepHint`；列表字段改 `headersNames: string[]`（服务端从 `headers_cipher` 的键派生），前端逐行渲染 |
| 3 | **命名漂移**：`PI_TOOL_KEY_REQUIREMENTS` 已删但 14 处引用未跟（含 onboarding 教新人改不存在的常量、0229 迁移注释称「映射为空」） | 全量改为 `PI_TOOL_CONFIG_REQUIREMENTS`：`key.ts` 注释、0229 注释、`docs/pi/add-tool-onboarding.md`（并把该文档 22 行 ASCII 框线图换成 mermaid，补 `optional/required` 语义表与消费端代码）。ADR-0102 作为历史记录不篡改，修订写进 ADR-0103「补充」节 |
| 4 | `weather/current.ts` 的 `?? OPEN_METEO_ENDPOINT` 不兜空串 | 改显式 `stored === null \|\| stored === ""` 判断 |

**同步改动**：`src/server/pi/tools/shared.ts`（context 加 env）、`src/server/pi/providers.ts`（执行器 context 传 env）、`src/server/pi/tools/registry.ts`（type + 门控 + dummyContext）、`src/components/admin/pi/PiToolsTab.tsx`（字段改名 + 标签）、i18n 中英各加 1 键、`tests/unit/pi-tool-config.test.ts`（适配 + 新增消费/optional 门控用例）。

**判定为非问题**（不改）：0229 无 `SELECT 1;`（含真实 ALTER，非零语句，`applyD1Migrations` 不报错，该规则只针对纯注释迁移）；ext1-10 与 key 链路属 ADR 背书的纯预留。
