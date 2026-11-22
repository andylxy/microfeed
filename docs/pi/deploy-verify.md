---
title: Pi 模块部署验证清单
description: Pi 助手模块上线后需手动验证的项目清单——本地 miniflare 无 env.AI / 真实 provider，以下运行时行为只能在部署环境或 wrangler dev --remote 确认。
---

本清单对应技术规范 `.tasks/2026-11-09-pi-ai-module-spec.md` §16「待补数据与未验证项」
与 `docs/pi/index.md` §未验证项。本地 miniflare **没有 `env.AI` 绑定、也没有真实第三方 provider**，
凡涉及真实模型调用与外部网络的项，本地均无法实测，必须部署后由人工确认。

每项给出：**验证目的 / 操作步骤 / 预期结果 / 不符时看哪**。验证完在本文件对应项打勾并记日期。

## 0. 默认 AI（Workers AI）—— 本地已验 + 远程待验

默认模型 = Workers AI，绑定名 `AI`，模型 id 由 `vars.PI_MODEL_ID` 给出。

### 0.1 静态配置一致性（本地已验 ✅ 2026-11-17）

不部署即可确认，已实测通过：

| 检查 | 命令 / 位置 | 预期 | 结果 |
| --- | --- | --- | --- |
| AI 绑定声明 | `wrangler.jsonc` `ai.binding` | `"AI"` | ✅ |
| 默认模型 id（本地） | `wrangler.jsonc` `vars.PI_MODEL_ID` | `@cf/zai-org/glm-4.7-flash` | ✅ |
| 默认模型 id（模板） | `wrangler.template.jsonc` `vars.PI_MODEL_ID` | 同上 | ✅ |
| 默认模型 id（生产实例） | `.microfeed/instances/ctwh-881019-xyz/wrangler.jsonc` | 同上 | ✅ |
| 类型已登记 | `src/worker-configuration.d.ts` | `PI_MODEL_ID: "@cf/zai-org/glm-4.7-flash"` | ✅ |
| DO 读到空 id 会 fail-fast | `src/server/pi/PiAssistant.ts:47-48` | 空 `PI_MODEL_ID` 抛 `aiNotConfigured` 500 | ✅（代码路径） |

**结论**：默认 AI 的**配置层**三处一致、类型已生成，DO 装配会在 id 缺失时明确报错而非静默。

### 0.2 运行时真实调用（需远程，待验 ⬜）

本地 miniflare 无 `env.AI`，必须 `wrangler dev --remote` 或部署后验证默认模型真能出字。

- **步骤**：
  1. `yarn manage dev`（或 `wrangler dev --remote`，带生产 AI 绑定）；
  2. 登录后台，进 `/[adminPath]/pi`，新建会话；
  3. 发一句普通对话（如「你好」），**不触发任何工具**；
  4. 观察是否流式返回正文。
- **预期**：默认 Workers AI（`@cf/zai-org/glm-4.7-flash`）流式返回对话正文，无 5xx。
- **不符时看**：
  - 报 `aiNotConfigured`（500）→ `PI_MODEL_ID` 未注入，查部署实例 `vars.PI_MODEL_ID`；
  - 报模型不存在 / 404 → 该模型 id 在当前账号 Workers AI 目录不可用，换 `vars.PI_MODEL_ID`；
  - 报配额 / 402 → Workers AI 免费额度耗尽。
- **记录**：⬜ 未验证（日期：____，账号：____，结果：____）

## 1. PiHarness 兼容自建 provider model（部分已验 🟡）

- **目的**：自建 provider 的 model 对象能否直接作 `defaults.model` / `setModel()`。官方只明示 `ai(model)`，
  这是缺数据项；它同时决定**对话主链路能否在 429 时自动切到第三方**。
- **拆成两层，分别验**：
  - **1a. 自建 model 对象能否被 pi-ai 调用**（不依赖 PiHarness）——**✅ 本地已验 2026-11-17**，
    见下方「本地探针验证」。
  - **1b. PiHarness 完整对话链路是否接受它作 `defaults.model` / `setModel()`**——⬜ 仍需 dev/部署，
    起服务后在对话 tab 切到该第三方 model 发消息。
- **1b 步骤**：配好第三方（见 §3）→ 起本地 dev → 对话 tab 模型切换器切到第三方 → 发一句话。
- **预期**：1a 通过 + 1b 通过 = 自建 provider 可作对话默认模型；1b 失败则降级——会话走 `createAI()` +
  `setModel()` 切已注册 provider，普通调用走 `callWithFallback`。
- **不符时看**：`src/server/pi/PiAssistant.ts:52-53`（`defaults.model` 传入处）、`providers.ts:buildModels`。
- **记录**：1a ✅；1b ⬜（日期：____，结果：____）

### 本地探针验证（1a，2026-11-17）

走项目真实代码路径 `buildModels` → `createProvider` → `models.completeSimple(model, {messages})`，
用真实 `.dev.vars` Key 打真实第三方端点：

| 观测 | 结果 |
| --- | --- |
| registry 注册 | 第三方模型进 registry，`provider=snv68fl baseUrl=https://token.sensenova.cn/v1`（baseUrl 拼接正确） |
| HTTP 往返 | 耗时 **2206ms**（真网络往返，非空返回） |
| 返回 block | `[thinking, text]`（SenseNova 默认开 reasoning，正文/推理分两类 block） |
| usage | input=135 / output=79（reasoning=47）/ total=214 |
| 正文 | 正确回答模型身份 |

**结论**：`createProvider` 造的自建 provider model 对象**能被 pi-ai 正常调用并返回正文**，
`baseUrl` 填 `https://token.sensenova.cn/v1`（**不带** `/chat/completions`，pi-ai 自动拼 `chat/completions`）
是对的。Key 通过 `envApiKeyAuth` → `defaultProviderAuthContext().env()` → **`process.env[apiKeyRef]`** 解析
（裸 node 探针须手动注入 `process.env`；wrangler dev 会把 `.dev.vars` 注入 worker `env`）。

## 2. 429 / 故障自动切换（`callWithFallback`，待验 ⬜）

- **目的**：`callWithFallback` 目前只接在 cron 的 `agent_prompt` 规则上；验证多 provider 按 priority
  顺序切换、全失败返回 `allProvidersFailed` 502。
- **步骤**：
  1. 配 ≥2 个 provider（Workers AI + 1 个第三方），第三方填一个**故意错误**的 Key 或不可达 URL；
  2. 建一条 `agent_prompt` 规则触发（或等 cron）；
  3. 观察执行记录 `pi_rule_run`：是否先试 Workers AI、失败后切第三方、全失败记 `allProvidersFailed`。
- **预期**：按 `providers.ts:154` 的顺序（Workers AI 第 1，其余 priority 升序）逐个尝试，行为与
  `providers.ts:isRetryable` / `providerErrorStatus` 一致。
- **不符时看**：`providers.ts:callWithFallback`、`pi_rule_run` 的 `status` / 错误字段。
- **记录**：⬜ 未验证（日期：____，结果：____）

## 3. 名录外第三方真实连通性（✅ 本地已验 2026-11-17）

- **目的**：需配好 Secret 与网络可达 URL。**第三方走标准 HTTP fetch（pi-ai `createProvider`），
  不依赖 `env.AI`，所以本地能验**——与 Workers AI（依赖云端 `env.AI` 绑定）本质不同。
- **已验 provider**：SenseNova `sensenova-6.8-flash-lite`，`base_url=https://token.sensenova.cn/v1`，
  `api_type=openai-completions`，`api_key_ref=PI_SENSENOVA_API_KEY`。
- **验证方式**：①直接 `curl` 端点 → HTTP 200 / 1.64s / 正常 `chat.completion`；②走项目真实
  `buildModels`+`models.completeSimple` 代码路径 → 2206ms 返回 `[thinking,text]` block + 正确正文（见 §1a）。
- **预期**：`buildModels` 装配成功、调用返回正文、`providerDefect` 不报配置问题 —— **均符合**。
- **本地配置落点**：provider 行在本地 D1 `pi_ai_provider`（id `snv68fl`，只存 `api_key_ref` 名，真值在
  gitignored `.dev.vars`）；生产部署须 `wrangler secret put PI_SENSENOVA_API_KEY` + UI 配同名 provider。
- **记录**：✅ 2026-11-17（provider：sensenova-6.8-flash-lite，结果：连通 + 真实调用返回正文）

## 4. 19 工具 schema token 数与误写率 p（待验 ⬜，缺数据）

- **目的**：spec §16 标注的 2 处缺数据。token 数影响上下文预算，误写率 p 影响自动写策略期望错误时长（T×p）。
- **步骤**：
  1. 对 19 个工具的 schema 统计精确 token 数（部署后用真实 tokenizer 或 provider 返回的 usage）；
  2. 灰度观察一段时间的自动写行为，统计异常 flag 率估计 p。
- **预期**：得到 19 工具 schema 的真实 token 数与 p 的实测取值，回填 spec §16。
- **记录**：⬜ 未验证（日期：____，token 数：____，p：____）

## 5. Pi 1.5 运行时行为（待验 ⬜）

- **目的**：1 秒流式丢失窗口、30 秒后台任务心跳、15 分钟 alarm 上限 / 10 分钟换 alarm、
  `afterFailedRun:"keep"` 排队行为——均为 pi-durable 1.5.2 的运行时表现。
- **步骤**：
  1. 对话中途刷新页面，重进看是否有 1 秒内的流式片段丢失；
  2. 建后台任务，观察 30 秒心跳是否续期；
  3. 建 >15 分钟的一次性提醒，看是否换 alarm；
  4. 制造一次失败 run，看 `afterFailedRun:"keep"` 是否把输入滞留排队。
- **预期**：与 spec §19 引用的 pi-durable 行为一致。
- **记录**：⬜ 未验证（日期：____，结果：____）

## 6. cron 真实触发间隔（待验 ⬜）

- **目的**：maintenance cron 实际触发间隔依赖部署环境，最坏延迟 59 秒（cron `*/1 * * * *`；2026-11-21 前为每小时一轮、最坏 3599 秒，见 ADR-0077 修订记录）。
- **步骤**：建一条到期提醒，记录 `pi_rule_run.started_at` 与规则 `next_run_at` 的差，多次取样。
- **预期**：触发不早于 `next_run_at`，延迟 ≤ 59 秒；跳过陈旧触发点（>24h）符合 spec。
- **记录**：⬜ 未验证（日期：____，取样差值：____）

## 汇总

| # | 项 | 本地可验 | 状态 |
| --- | --- | --- | --- |
| 0.1 | 默认 AI 静态配置 | ✅ | ✅ 2026-11-17 |
| 0.2 | 默认 AI 真实调用 | ❌ 需远程（本地无 `env.AI`） | ⬜ |
| 1a | 自建 provider model 可被 pi-ai 调用 | ✅ 本地探针 | ✅ 2026-11-17 |
| 1b | PiHarness 完整对话链路接受自建 model | ❌ 需 dev/远程 | ⬜ |
| 2 | 429 故障自动切换 | ❌ 需远程 | ⬜ |
| 3 | 第三方真实连通性 | ✅ 本地 HTTP | ✅ 2026-11-17（sensenova-6.8-flash-lite） |
| 4 | 工具 schema token 数 / p | ❌ 缺数据 | ⬜ |
| 5 | Pi 1.5 运行时行为 | ❌ 需远程 | ⬜ |
| 6 | cron 真实触发间隔 | ❌ 需部署 | ⬜ |

> **第三方 vs Workers AI 的本地可验性差异**：第三方 provider 走标准 HTTP fetch（pi-ai `createProvider`），
> Key 从 `process.env[apiKeyRef]` 读，本地就能真调用（§1a/§3 已验）。Workers AI 走 Cloudflare 云端 `env.AI`
> 绑定，本地 miniflare 只有空壳插座、无真 GPU，必须 `--remote`/部署（§0.2）。

## 相关

- 技术规范：`.tasks/2026-11-09-pi-ai-module-spec.md`（§16 待补数据 / §19 DO 装配 / §24.4 偏差台账）
- 模块总览：`docs/pi/index.md`（§未验证项）
- 本地环境：`docs/agents/local-env.md`
