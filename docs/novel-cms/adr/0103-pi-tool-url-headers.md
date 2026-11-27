# ADR-0103: Pi 工具 url + 自定义 header 外置——分两类配置 + ext1-10 通用兜底槽

现状：`pi_tool_registry` 表（`migrations/0225` + `0229`）有 `name`/`enabled`/`updated_at`/`api_key_cipher`/`api_key_hint` 五列，只管工具全局启停 + 密钥。工具的**请求 url** 与**自定义请求头**仍硬编码在代码里——天气工具的 `OPEN_METEO_ENDPOINT` 是 `weather/current.ts:19` 的常量；全站 22 个对话工具无一用自定义 header，但一旦接第三方工具（带鉴权头/非默认端点）就只能改代码。

根因：用户要求在 `/admin/pi/tools` 页统一管理工具的 url 与 header，不在代码里写死。此前 ADR-0102 只外置了密钥一类，url/header 是自然延伸。

- 状态：Accepted（2026-11-27 拍板，方案② 分两类 + 声明门控；分叉选 C——天气工具做 url 首个消费者 + url 回落默认；ext1-10 兜底槽并行落地）
- 被 ADR-0106 修订：本文的声明形状 `{key?, url?, headers?}` 与 D10 的 `{url: true, headers: "optional"}` 已过时——现在三属性全部必填，天气工具写作 `{key: false, url: true, headers: "optional"}`。
- 关联：ADR-0082（provider 密钥加密存表）、ADR-0102（工具密钥加密存表，本决策的照抄对象）、ADR-0091（执行器最小权限，不涉及）
- 依据：`migrations/0205:192`（`pi_ai_provider.base_url` 明文列先例）、`src/shared/Pi.ts:1045`（`isSafePiProviderUrl` SSRF 校验）、`src/server/pi/key-crypto.ts`（`encryptProviderKey`/`decryptProviderKey`）、`src/server/pi/providers.ts:112`（`providerDefect` 双检查范式）

## 决策

1. **D1 url 与 header 分两类，不一刀切密文**。url 走**明文列**（`base_url`，照 `pi_ai_provider.base_url` 先例）——url 不是机密、且要参与 SSRF 的 https 校验（密文看不到就校验不了）。header **值**走**密文列**（`headers_cipher`，照 key 模式）；header **名字**是该密文 JSON 的键，不另存名字列（两处各存一份名字会让清单与密文对象有机会对不上）。
2. **D2 迁移 0230 加 12 列 = 2 专用列 + ext1-10 通用兜底槽**。2 专用列：`base_url`/`headers_cipher`。ext1-10 照 `pi_ai_provider`/`pi_task` 的「ext1~ext10 预留」范式，兜「未预见配置」。
3. **D3 ext 槽使用约定（防裸槽误用）**：ext 槽**只兜未预见配置**；已知配置（key/url/header）一律走专用列，**禁**塞 ext 槽（语义清晰 + 可回滚，不因有 ext 就退化为「什么都能塞」）。用某个 ext 槽前**必须**先在本 ADR 追加一行记录「extN = 什么用途」再写代码；ext 槽是 TEXT 裸槽，**不建索引**、不参与装配门控。
4. **D4 工具声明「需要哪几类外置配置」用外围映射**。`defineTool` 无自定义字段（同 ADR-0102 D3），把 `PI_TOOL_KEY_REQUIREMENTS` 扩展为 `PI_TOOL_CONFIG_REQUIREMENTS: Record<工具名, {key?, url?, headers?}>` 单一真源。写 `weatherCurrent: {url: true}` 作为首个消费者。
5. **D5 装配门控按配置敏感度分流（url 宽、key/header 严）**：
   - **key/header 严**：声明了但密文缺失/不可解 → **跳过**该工具（照 ADR-0102 选型，一个工具配错不拖垮全部）。
   - **url 宽**：声明了但 `base_url` 为空 → **照常注册**，工具内 execute 读 `base_url`、读不到回落代码默认值（url 有公开默认值可言，天气默认 Open-Meteo）；`base_url` 非空但非 https → **跳过**（SSRF 红线，不回落）。
   - 门控强度不一致的原因：url 有「公开默认值」、key/header 是机密无默认值概念。**url 例外必须在此写清，避免后人误读为漏做**。
6. **D6 只作用于对话工具装配路径**，不涉及执行器（ADR-0091 最小权限，同 ADR-0102 D6）。

## 代价与局限

- header 值加密后无法在 UI 回显原值，只回显**名字**；改名/删名走「合并写」的 `remove` 列表，改值在该行重填（其余名字不受影响）。
- url 宽门控意味着「声明 url 但库里没填」不报错、静默用默认值；超管要识别「是否用了非默认 url」需看 tools 页 `base_url` 是否为空。
- ext1-10 当前全部 NULL（纯兜底），本次无任何 ext 槽被占用。

## 实施

- 迁移：`migrations/0230_schema_pi_tool_url_headers.sql`（加 12 列）。
- 方案：`docs/plan/2026-11-27-pi-tool-url-headers.md`（改动清单、执行顺序、验收标准）。

## 补充（2026-11-27 code-review 后修订）

首版实现只做到「header 值加密入库 + 门控」，**没有消费端**：全仓无任何 `execute` 调 `readToolHeadersCipher` 解密拼 `fetch`，且 `headers?: boolean` 一种取值同时被当作「支持填」和「必需」——没有任何工具声明 headers（声明了就会被严门控跳过，升级当天工具消失），于是 `/ajax/pi/tools/[name]/headers` 恒返 400、UI 分区永不渲染，整条 header 能力生产不可达。据此修订：

7. **D7 `headers` 声明分强度，取代 D4 的布尔值**：`headers?: "optional" | "required"`。`optional` = 「填了更好」（自建网关鉴权头），`required` = 「没它跑不起来」。写入入口按「声明了即开放」判定（`req.headers !== undefined`），不再要求恰好为 `true`。
8. **D8 门控细分（修订 D5 的「header 严」）**：`required` 缺或坏 → 跳过；`optional` **缺 → 照常注册**（execute 拿到空 header 集合）、**坏 → 跳过**（KEK 变了/密文坏时静默降级成空头会让请求带错误鉴权发出，fail-closed 更符合 fast-fail）。url 与 key 的语义不变。
9. **D9 消费端落地**：`PiToolContext` 增 `env`（解密 KEK 来源），`tool-registry-store.ts` 增 `readToolRequestHeaders(db, env, name)` —— 逐值解密 `{名:密文}` JSON 返回扁平对象、未配置返回 `{}`；天气工具 `execute` 调用它并拼进 `fetch(url, {headers, signal})`，同时改用 `new URL(endpoint)` + `searchParams.set` 拼参（base_url 自带 query 时字符串拼接会拼出第二个 `?`）。
10. **D10 天气工具声明 `{url: true, headers: "optional"}`**：成为 url 与 header 两者的首个消费者，升级当天默认无配置 → 照常注册、照常请求。

修订后行为：tools 页对天气工具同时显示「请求地址」与「自定义请求头」两个可填分区；填了就生效、没填不影响工具注册。

## 补充二（2026-11-27 第二轮 code-review 后修订）

11. **D11 删掉 `headers_hint` 列（0230 由 13 列改为 12 列）**：名字是 `headers_cipher` 这个 JSON 的键，单独存一份明文清单属于「同一事实两处存」。派生值只从密文键读，`listToolRegistry` 的 `headersNames` 就来自 `Object.keys(JSON.parse(headers_cipher))`，不再有第二份可漂移的清单，也不再需要「坏 hint 回落空数组」的容错分支（解析失败就地抛，符合 fast-fail）。
12. **D12 header 写端点改合并语义**：body `{headers?: {名字: 值}, remove?: [名字]}`。值只存密文、不回显，若整组覆盖写，管理员只想加一个新头时无法把原有头的值一起提交回来，原有头会被静默删掉。合并写让「未提交的名字」原样保留，删除走 `remove`；全删光时密文写空串（读路径把空串与 NULL 都当未配置）。响应回 `{ok, headersNames}` 供前端就地更新回显。
13. **D13 「是否有外部配置」判定收成单一函数** `hasExternalToolConfig(requirement)`（`tools/registry.ts`），装配门控、管理页 `hasExternalConfig`、门禁脚本三处共用；解密循环也收成 `decryptToolHeaders(env, cipher)`，门控与 `readToolRequestHeaders` 共用一份。
14. **D14 上游故障单独错误键**：天气工具超时/非 2xx/响应形状不符抛 `errors.pi.upstreamFailed`（HTTP 502）。原先把这些挂 `invalidInput`（400 语义）会让用户看到「输入无效」而输入并无问题。
