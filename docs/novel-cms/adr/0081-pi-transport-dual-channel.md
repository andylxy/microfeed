# ADR-0081: ADR-0082 transport——本地 REST、生产 binding

Pi 默认模型 `@cf/zai-org/glm-4.7-flash` 是 Cloudflare Workers AI 模型。`agents@0.33.0` 的 `createAI(settings)` 提供两条互斥的物理通道（`node_modules/agents/dist/images-CfuRCjwq.js` L734-737）：

- `bindingTransport`（L528，`env.AI.run` 于 L548）：生产 Workers 走 Cloudflare 内网专用通道，正常；本地 Miniflare 的 `env.AI` 无真实后端（miniflare 原文 `DO-NOT-USE-this-resource-will-never-have-a-local-simulator`），调用稳定返回 `internal error; reference=…`。
- `httpTransport`（L640）：`POST https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/run/{model}`（L314/678），带 `Authorization: Bearer <apiToken>`（L682+690），响应由 `bareWorkersAIAnswer`（L609）解包成 binding 形状。实测同模型同凭据 HTTP 200。

现状：`PiAssistant.ts:55` 与 `providers.ts:156` 都用 `createAI({binding: env.AI})` 固定走 binding。本地手动选 Workers AI 时 `prefModelApplied=true` 跳过第三方 fallback，直接打到本地坏 binding → 约 98 秒后 `model_error`。而第三方 provider 走 `createProvider` 纯 HTTP，本地与生产都可用。

- 状态：Accepted（2026-11-19 拍板，尚未实施）
- 关联：ADR-0077（Pi 数据载体）、ADR-0079（provider 全局化）、ADR-0080（物理删除）
- 依据：`node_modules/agents/dist/images-CfuRCjwq.js` L314/528/548/598/609/640/678/682/690/734-737、L `index.d.ts` L242-251；本轮 REST 直连 200 与 binding 500 实测

## 决策

1. **D1 两条通道按环境选，用 SDK 原生开关，不写自定义 HTTP 客户端**。`createAI` 的 `settings` 二选一：有 `apiToken` + `accountId` → `httpTransport`（REST）；否则 `createAI({binding: env.AI})` → `bindingTransport`。不另起 fetch 封装、不改模型 id、不引入 AI Gateway。
2. **D2 环境判据 = 本地专用变量 `PI_CLOUDFLARE_API_TOKEN` 是否非空**。该变量只在本地 `.dev.vars` 填真实 Cloudflare API Token；`wrangler.jsonc` 的 `vars` 登记空默认（生产读到空串 → 走 binding）。不依赖 `DEPLOYMENT_ENVIRONMENT`（本地实例写死 `production`，不可用）；DO 层拿不到 request，因此不用 hostname 判据、也不新增 ajax→DO 的 `isLocal` 入参。
3. **D3 变量名不与 vite-plugin 冲突**。禁用根 `.env` 的 `CLOUDFLARE_API_TOKEN`（`@cloudflare/vite-plugin` 会拿它建 remote session，缺 workers 权限时 dev 起不来，2026-11-19 已踩）。新变量独立命名 `PI_CLOUDFLARE_API_TOKEN`，只被 Pi 的 `createAI` 读取。
4. **D4 改两处装配点，共用同一判据**：`PiAssistant.ts:55`（构造默认模型）与 `providers.ts:156`（`buildModels` 的 registry 装配）。封装成一个按 `env` 返回 `AI` 的工厂函数，两处调用，避免判据散落。`accountId` 取现成的 `env.MICROFEED_CLOUDFLARE_ACCOUNT_ID`（本地实例已有值 `77f8238a…`）。
5. **D5 第三方 provider 通道不变**。非 Workers AI 模型仍走 `providers.ts:147` 的 `createProvider({baseUrl, apiKey, api})` 纯 HTTP，与 AI transport 无关；生产可用性仍依赖两件事：重建 `pi_ai_provider` 配置行 + `wrangler secret put PI_SENSENOVA_API_KEY`（snapshot 排除该表）。
6. **D6 生产行为零改动**。生产读不到 `PI_CLOUDFLARE_API_TOKEN`（空串）→ 一律 `bindingTransport`，与改动前完全一致；REST 通道只在本地生效。
7. **D7 工厂判据双真 + 冲突 fast-fail**。SDK 的 `createTransport`（`images-CfuRCjwq.js` L734-737）是「`binding !== undefined` 优先，否则要求 `accountId && apiToken` 双真，都不满足直接 `throw`」，**不会静默回落**。因此工厂必须：`token.trim()` 与 `accountId.trim()` **双非空** → `createAI({accountId, apiToken})`；**双空** → `createAI({binding: env.AI})`；**只有 token 有、accountId 空** → 主动 `throw`（配置自相矛盾：token 只在本地填，而本地实例 `wrangler.jsonc` 恒定有 accountId，此组合只能是误配，fast-fail 暴露比静默回落 500 更早）。工厂**绝不能同时传 `binding` 与 `accountId/apiToken`**——binding 优先会让 REST 永远不生效。两处装配点只调工厂、不各自判 `env`。

## 考虑过的选项

- **A′（AI Gateway binding fetch）**：不选。SDK 注释（`index.d.ts` L245-248）明确 `env.AI.fetch()` 只覆盖非 Workers AI 模型对象，`@cf/` 仍走 `env.AI.run`；gateway fetch 与 run 共用同一条 miniflare remote proxy，本地能否绕开 500 未验证，属 go/no-go 命门。
- **本地 fallback 到第三方 sensenova（原 B / `prefModelApplied` 机制）**：不选。它改变了实际模型（glm → sensenova），用户要的是本地仍用同一个默认 Workers AI 模型，只是换物理通道。
- **ajax 层算 hostname 传 `isLocal` 进 DO**：不选。DO 是 RPC 调用拿不到 request，需改 `submitPrompt`/`readState` 入参签名并扩散到多个端点；token 非空判据等价区分本地/生产且改动面更小。
- **统一全站走 REST（生产也用 API Token）**：不选。生产要新增强制 secret、多一次公网 HTTP 依赖（限流/故障面），且把本地问题搬到生产。生产 binding 本就正常，无收益。
- **自定义 HTTP 客户端直调 REST**：不选。SDK 的 `httpTransport` 已处理响应解包、错误规范化、gateway 头，重写等于造轮子且丢 SDK 语义。

## 后果

- **凭据**：本地 `.dev.vars` 新增一个 Cloudflare API Token（需 Workers AI 权限，用现有 OAuth token 末行或专用 API Token 均可）。该文件已在 `.gitignore`，不入库、不回显。生产不配此变量。
- **改动面**：`src/server/pi/PiAssistant.ts`、`src/server/pi/providers.ts`（各 1 处装配）、`src/env.d.ts`（两个 `Env` interface 各加 1 个可选字段）、根 `wrangler.jsonc`、`wrangler.template.jsonc`（manage 生成实例的模板）与本地实例 `wrangler.jsonc`（三处 `vars` 各加空默认；模板不加则重生成实例后丢键 → 本地回落 binding）。`manage-cli` 的 secret 清单不动（该变量不是生产 secret）。
- **行为变化**：本地默认模型从「500 + 重试风暴」变为「REST 200 正常回复」；本地第三方模型、生产全部模型行为不变。
- **风险 1（凭据变动）**：本地 token 是动态值（OAuth token 重登会变），失效后本地 Workers AI 会回到 500；需重新填入 `.dev.vars`。生产不受影响。
- **风险 2（误配）**：若生产 env 误填 `PI_CLOUDFLARE_API_TOKEN`，生产会改走公网 REST。缓解：生产 `vars` 只登记空默认、不登记为 secret、不写部署文档配置步骤；`buildModels` 诊断日志增加 `transport` 字段，便于发现意外通道。
- **风险 3（本地网络）**：REST 走公网 `api.cloudflare.com`，本地需能直连（已实测可达）；代理状态波动时可能失败，生产 binding 无此依赖。
- **双模式仍在**：binding/REST 两条通道长期共存，SDK 负责分流。本 ADR 消除的是「本地选 Workers AI 必失败」，不是消除双通道；统一单通道需另立 ADR。
- **测试**：测试只写不跑；门禁由用户手动触发 `.microfeed-gate-subset`。验证用只读探针（构造期日志 `transport` 字段 + 本地浏览器实测回复）。

## 数据完整性 / 异常量化核准（2026-11-19，源码 + 只读探针，未实施）

> 事实来源：`node_modules/agents/dist/images-CfuRCjwq.js`（L314/598-628/640-702/734-737）、`src/env.d.ts`、根与实例 `wrangler.jsonc`、`.dev.vars`、只读 node 探针（URL 字节数/解析）。结论三档：**可以 / 不可以 / 有条件可以**（写条件）。未实测项明确标注依据。

### A. 环境判据与凭据（7 项）

| # | 场景 | 触发条件 | 量化事实 | 结论 / 行为 |
|---|---|---|---|---|
| A1 | token 空 / 未定义 | 生产或本地未填 | `Env.PI_CLOUDFLARE_API_TOKEN?: string`；`wrangler.vars` 登空默认 `""`；`.trim()` 后长度 **0** | **可以**：走 `binding`，生产行为零改动 |
| A2 | token 非空但 accountId 空 | 某环境只填 token、没 accountId | SDK L736 `accountId && apiToken` **双真**才 REST；L737 否则 `throw "createAI requires { binding }..."`；**不回落 binding** | **不可以静默**：按 D7 工厂主动 `throw`（配置矛盾 fast-fail）；回落 binding = 本地 500 更隐蔽 |
| A3 | token 首尾空白 | `.dev.vars` 写成 `" token "` | `withCredential` L600 `Bearer ${token}` **不 trim** → `Bearer  token`（双空格）；探针实测 `' tok'` trim 前后不等 | **不可以**：工厂 `.trim()` 后再传，否则认证 401 |
| A4 | token 失效（OAuth 重登） | 重登后旧 token 作废 | token 是动态值，重登即变；失效 REST 返回 401（**未实测**，依据 HTTP 语义 + SDK 无重试） | **有条件可以**：需重填 `.dev.vars`；生产不依赖 token，不受影响 |
| A5 | token 权限不足 | 无 Workers AI 写权限 | 授权前实测失败、补 `ai:write` 后 REST 200（本轮实测） | **不可以**：403 fail-closed 到上层 `model_error` |
| A6 | 生产误填 token | 生产 `wrangler secret put PI_CLOUDFLARE_API_TOKEN` | 生产 vars 空默认，secret 覆盖 → token 非空 → 生产走公网 REST | **不可以（设计外）**：缓解见风险 2，`piDebug transport` 字段暴露意外通道 |
| A7 | 变量名拼错 / 未登 vars | `.dev.vars` 名写错 或 vars 未登该键 | `env` 只暴露**已声明绑定**（`wrangler.vars` 未登 → `env` 读不到，同 `RESEND_FROM` 注释）；读不到恒 `undefined` | **不可以**：回落 binding → 本地 500；须在 vars 登记该键 |

### B. transport 分流正确性（4 项）

| # | 场景 | 触发条件 | 量化事实 | 结论 / 行为 |
|---|---|---|---|---|
| B1 | binding 优先吞掉 REST | 工厂**同时**传 `{binding, accountId, apiToken}` | SDK L735 `if (binding !== void 0) return bindingTransport(...)` **先判**，REST 分支永不达 | **不可以**：工厂只能二选一传，绝不并传 |
| B2 | 两处装配点判据不一致 | `PiAssistant:55` vs `providers:156` | 两处都调同一工厂、工厂单点判据；`createAI(` 在 providers 仅 **156** 一处、PiAssistant 仅 **55** 一处 | **可以**：判据单源，两处不会走不同通道 |
| B3 | 返回实例两处用法不同 | PiAssistant 用 `ai(id)` 取 `model.provider/id`；providers 用 `createAI(...).provider` | `ai(id)` 与 `.provider` 都是 `createAI` 实例成员，同一工厂返回值两种用法均成立 | **可以**：工厂返回 `ReturnType<typeof createAI>`，两处调用形态不变 |
| B4 | accountId 来源缺失 | 本地实例 vs 根 wrangler | 实例 `wrangler.jsonc:78` 有 `77f8238a…`（**32** 位 hex）；根 wrangler accountId 命中 **0** 处 | **有条件可以**：本地实例有 accountId（REST 前提成立）；生产无 accountId 也不需要（binding） |

### C. REST 通道运行时（5 项）

| # | 场景 | 触发条件 | 量化事实 | 结论 / 行为 |
|---|---|---|---|---|
| C1 | model id 污染 URL | 模型 id 含特殊字符 | SDK L641 accountId 做 `encodeURIComponent`（32→32 不变）；L678 model **不编码**直接拼；实测 URL **111 字节 / 9 段**、host=`api.cloudflare.com`；**反例**：id 含 `?`→变 search、含 `#`→变 hash、含空格→`%20` | **可以**：当前 `@cf/zai-org/glm-4.7-flash`（25 字符）无 `?#空格`；模型 id 变更须避开这 3 类字符 |
| C2 | REST 错误包不解包 | HTTP 200 但 `success:false` | L609 `bareWorkersAIAnswer`：非 ok 或非 json → 原样返回；ok+json 且 `success===true` → 解包 `result`；否则原样 text | **有条件可以**：`success:false` 不解包、按 binding 形状交给上层；Cloudflare REST 错误通常非 2xx（实测成功路径 200 `success:true`） |
| C3 | 本地网络不可达 | 代理波动 / 断网 | REST 依赖公网 `api.cloudflare.com`；此前实测直连可达、代理 `10808` 曾不通 | **有条件可以**：本地需公网可达；生产 binding 无此依赖 |
| C4 | 带 tools 调用 | 工具调用走 REST | 实测带 **2** 个 tools 请求 HTTP 200 / 8.5 秒 | **可以**：tools 在 REST 通道正常 |
| C5 | 限流 / 超时 | REST 429 / 5xx | 非 2xx → `bareWorkersAIAnswer` 不解包、原样返回 → 上层按错误处理 | **可以**：与 binding 错误同路径，进 fallback（见 D3） |

### D. fallback 与模型选择（3 项）

| # | 场景 | 触发条件 | 量化事实 | 结论 / 行为 |
|---|---|---|---|---|
| D1 | transport 干扰模型选择 | 手动选 Workers AI | `prefModelApplied` 状态机只控制「是否 setModel 第三方」，**不读 transport**；本 ADR 不改该状态机 | **可以**：transport 只换物理通道，不改模型选择 |
| D2 | 本地 REST 成功仍触发 fallback | 本地 Workers AI REST 200 | REST 200 → 无 error → 不进 fallback；对比改动前 binding 500 → **98 秒** `model_error` | **可以**：目标行为，本地不再打挂 |
| D3 | 生产 binding 失败丢 fallback | 生产 binding 429/5xx | fallback 按 `priority` 逐个试（`providers.ts` 既有逻辑，本 ADR 不碰） | **可以**：生产 fallback 不变 |

### E. 部署与配置同步（4 项）

| # | 场景 | 触发条件 | 量化事实 | 结论 / 行为 |
|---|---|---|---|---|
| E1 | 根 wrangler vars | 生产部署 | 根 `wrangler.jsonc` vars 加 `"PI_CLOUDFLARE_API_TOKEN": ""`（空串→binding）；根 wrangler accountId **0** 处 | **可以**：生产 token 空 → binding，行为零改动 |
| E2 | 实例 wrangler vars | 本地实例 | 实例 `wrangler.jsonc` vars 已有 accountId；加 `"PI_CLOUDFLARE_API_TOKEN": ""` 空默认 | **可以**：本地 `.dev.vars` 覆盖 token，accountId 已有 |
| E3 | 本地 .dev.vars 填 token | 本地联调 | `.dev.vars` 在 `.gitignore`；当前实例 `.dev.vars` 命中 token **0** 处（待手填 1 行） | **可以**：本地手填、不入库不回显 |
| E4 | 生成类型 `worker-configuration.d.ts` | vars 新增键 | `ProcessEnv extends Pick<Cloudflare.Env, ...>`（L35）自动收清单；新键登 vars 后需重新生成 | **有条件可以**：生成产物不手改，按项目流程重生成；`env.d.ts` 手写两个 interface 各加 1 个可选字段 |

### F. 与 ADR-0082 叠加（2 项）

| # | 场景 | 触发条件 | 量化事实 | 结论 / 行为 |
|---|---|---|---|---|
| F1 | 字段重叠 | 0081 token vs 0082 key 密文 | 0081 用 `PI_CLOUDFLARE_API_TOKEN` + `MICROFEED_CLOUDFLARE_ACCOUNT_ID`；0082 用 `api_key_cipher`/`api_key_hint` + `UPLOAD_SIGNING_KEY`；字段 **4 个**互不重叠 | **可以**：两套判据正交，改一方不动另一方 |
| F2 | 装配点互扰 | `createAI` transport vs `createModels({credentials})` | 0081 改 `createAI`（`PiAssistant:55` / `providers:156`）；0082 改 `createModels`（`providers:152`）与 `providerDefect`；同一 `buildModels` 内两处独立 | **可以**：改任一方不影响另一方 |

### 小结

- **25 个场景全部给出三档结论**：可以 **14** / 有条件可以 **5** / 不可以 **6**（A 段 1/1/5、B 段 2/1/1、C 段 3/2/0、D 段 3/0/0、E 段 3/1/0、F 段 2/0/0）。
- **6 个"不可以"是硬约束**，实现时必须守住：A2（token 有 accountId 无 → fast-fail）、A3（token 必 trim）、A5（token 需 ai:write）、A6（生产禁填 token）、A7（vars 必登记键）、B1（工厂禁并传 binding 与 token）。
- **建议实现顺序**：先加 vars 空默认 + env 类型 + `.dev.vars` token，再落工厂（含 trim + 双真 + 冲突 throw），最后改两处装配点 + 日志 `transport` 字段。
- 本表为只读核准，**未实施、未跑门禁**；A4/A5 的 401/403 为源码 + HTTP 语义推断，已在表内标注「未实测」。
