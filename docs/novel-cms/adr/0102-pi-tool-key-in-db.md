# ADR-0102: Pi 工具密钥加密存 D1——tools 页填 key + 双条件装配门控

现状：`pi_tool_registry` 表（`migrations/0225`）只有 `name`/`enabled`/`updated_at` 三列，只管工具全局启停。工具调用若需外部 API key（如未来接 OpenWeatherMap、Tavily），当前没有承载位置——只能硬编码进代码或走 Workers Secret 绑定（`PiToolContext` 只有 `db`+`ownerUserId`，工具层连 `env` 都拿不到）。

根因：用户希望在 `/admin/pi/tools` 页统一管理带 key 的工具：页面填 key、免改代码；注册时做双条件门控——「没启用 or 没填 key 不注册，启用且填了 key 才注册」。此前我据 `mail-config.ts:19-20`「密钥永不进 DB」判断与设想冲突，但那条铁律属**邮件模块**；用户指定参考的 **AI provider 走相反路径**——key 加密存 D1（`pi_ai_provider.api_key_cipher`，ADR-0082），是「明文不落库、只存密文+hint」，不是「key 不能进 DB」。按域区分后，工具 key 采用 provider 同款模式。

- 状态：Accepted（2026-11-27 拍板，方案三项分叉：缺 key 跳过 / KEK 复用 / 接受纯预留）
- 关联：ADR-0082（provider 密钥加密存的照抄对象）、ADR-0091（执行器最小权限，本决策不涉及执行器）、ADR-0101（默认助手两级工具）
- 依据：`src/server/pi/key-crypto.ts`（AES-GCM 封装）、`src/server/pi/db-credential-store.ts`（读取先例）、`src/server/pi/handlers.ts:1013-1027`（`assertProviderUsable` 双条件判据）、`migrations/0208`（加列范式）

## 决策

1. **D1 密钥值加密存 D1，工具表加两列**。`pi_tool_registry` 增 `api_key_cipher`（AES-GCM 密文 JSON 三段）与 `api_key_hint`（末四位提示）。明文不落库、不进日志、不进响应。NULL = 未配置 key。
2. **D2 复用现成加密范式，不造轮子**。加密走 `key-crypto.ts` 的 `encryptProviderKey`/`decryptProviderKey`（转发 `webhooks/crypto.ts` 的 AES-GCM）；KEK 用 `UPLOAD_SIGNING_KEY`（常驻绑定，本决策**不新增任何环境变量**）。
3. **D3 工具声明「哪些需要 key」用外围映射，不改 SDK**。`defineTool` 的 `ToolRegistration`（`pi-durable/types.d.ts:285`）无自定义字段，故在 `registry.ts` 建 `PI_TOOL_KEY_REQUIREMENTS: Record<工具名, key 语义名>` 单一真源。当前映射为空（现有工具均免密钥，含免密钥 Open-Meteo 的天气工具），门控对现有工具零影响。
4. **D4 双条件装配门控：缺 key 跳过，不抛错**。`installPiTools` 装配前（现有「禁用名单」过滤之后）对每个工具查：若它在 `PI_TOOL_KEY_REQUIREMENTS` 中，读其密文 → 解密失败或为空则**跳过该工具注册**（其余工具照常装配），成功才装入 registry。与 provider 的 `assertProviderUsable` 抛错不同——那是「启用动作」语境需明确报错，装配语境用一个工具配错拖垮全部助手的代价更大，故选跳过。
5. **D5 明文只在写请求体短暂出现**。填 key 端点收明文 → 立即 `encryptProviderKey` → 密文入库、hint 回显；列表只读接口只返回 `needsKey` + `apiKeyHint`（末四位），不返密文/明文。编辑留空 = 不换 key（照 `PiProviderTab`）。
6. **D6 不涉及执行器**。执行器走独立 `executorToolset`（ADR-0091 最小权限），本表与门控只作用于对话工具装配路径。

## 代价与局限

- 当前无工具需要 key，本决策是纯基础设施预留——只有未来接带 key 工具时 `PI_TOOL_KEY_REQUIREMENTS` 才有条目。
- 装配门控需要 `env` 解密钥：`installPiTools` 签名加 `env` 参数，调用方 `PiAssistant.ts:106` 从 DO 构造已有的 `this.env` 传入。
- 缺 key 跳过是静默的（不抛错），超管需从 tools 页的 `needsKey` + hint 判断配置状态；不提供运行时告警。

## 实施

- 迁移：`migrations/0229_schema_pi_tool_key_cipher.sql`（加两列）。
- 方案：`docs/plan/2026-11-27-pi-tool-key-management.md`（改动清单与验收标准）。
