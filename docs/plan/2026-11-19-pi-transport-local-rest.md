# 功能：Pi Workers AI 双通道 transport（本地 REST / 生产 binding）

- **状态**：✅已完成（2026-11-19，证据见「完成记录」）
- **日期**：2026-11-19
- **触发**：用户确认走 ADR-0081（SDK 原生双 transport）。本地 Miniflare 手动选 Workers AI 默认模型 `model_error`，根因是 `env.AI.run` 无本地后端；REST 直连同模型同凭据 HTTP 200。要求本地仍用同一个默认模型、只换物理通道。
- **关联**：ADR-0081（本轮先写）。相关前序：`2026-11-18-pi-chat-controls-thinking.md`（日志四字段）、`2026-11-18-pi-chat-model-selector.md`（模型下拉）。

## 根因（源码 + 实测）

| 证据 | 事实 |
|---|---|
| SDK transport 二选一 | `images-CfuRCjwq.js` L734-737：`binding !== undefined` → `bindingTransport`；否则 `accountId && apiToken` → `httpTransport`；互斥 |
| binding 路径 | L528/L548 `env.AI.run()`；本地 miniflare 原文 `DO-NOT-USE-this-resource-will-never-have-a-local-simulator`；实测 `internal error; reference=…`，栈落 miniflare `entry.worker.js:4723` |
| REST 路径 | L314 `REST_API_ORIGIN=https://api.cloudflare.com/client/v4/accounts`；L678 `${runBase}/run/${model}`；L682/690 `fetch(url, {headers: withCredential(..., "authorization", apiToken)})`；响应经 L609 `bareWorkersAIAnswer` 解包成 binding 形状；实测简单请求 200 / 带 2 tools 200 |
| 项目装配点 | `PiAssistant.ts:55`、`providers.ts:156` 均为 `createAI({binding: env.AI})` 固定 binding |
| 为何 fallback 没救 | 手动选 Workers AI → `setModel()` 置 `prefModelApplied=true`（L237）→ `ensurePreferredModel()` 首行 early return（L127）跳过第三方 fallback |

## 决策与落点

| 项 | 实现 |
|---|---|
| 通道工厂 | `src/server/pi/` 新增小工厂（或就近放 `providers.ts` 导出）：`token = env.PI_CLOUDFLARE_API_TOKEN?.trim()`、`accountId = env.MICROFEED_CLOUDFLARE_ACCOUNT_ID?.trim()`。**双非空** → `createAI({accountId, apiToken: token})`（REST）；**双空** → `createAI({binding: env.AI})`（binding）；**token 有、accountId 空** → 主动 `throw`（配置矛盾 fast-fail，SDK L737 也不会回落）。**禁止同时传 binding 与 accountId/apiToken**（SDK L735 binding 优先会让 REST 永不生效）。判据单点、两处共用。 |
| 装配点 1 | `PiAssistant.ts:55` 构造默认模型 `const ai = createAI({binding: env.AI})` → 改用工厂；`piDebug("PiAssistant.construct")` 增打 `transport` 字段（`rest` / `binding`）。 |
| 装配点 2 | `providers.ts:156` `models.setProvider(createAI({binding: env.AI}).provider)` → 改用同一工厂。`buildModels` 的诊断日志增打 `transport` 字段。 |
| env 类型 | `src/env.d.ts` 两个 `Env` / `Cloudflare.Env` interface 各加 `PI_CLOUDFLARE_API_TOKEN?: string`，注释写明「本地专用；生产空串→binding；不进生产 secret」。 |
| vars 空默认 | 根 `wrangler.jsonc` 与本地实例 `.microfeed/instances/ctwh-881019-xyz/wrangler.jsonc` 的 `vars` 各加 `"PI_CLOUDFLARE_API_TOKEN": ""`（生产读到空串→binding；实例由 `.dev.vars` 覆盖）。 |
| 本地凭据 | 本地 `.dev.vars` 填 `PI_CLOUDFLARE_API_TOKEN = "<Cloudflare API Token>"`（需 Workers AI 权限）。该文件 gitignore，不入库、不在文档与回复中回显明文。 |
| 不动 | 第三方 `createProvider`（`providers.ts:167`）、fallback 策略、`prefModelApplied` 状态机、模型 id、API schema、D1、迁移、权限码、AdminPageGuards：**全部不改**。 |

## 查重与扩展点

- 既有实现：`createAI` 已支持双 transport（SDK 原生），项目只用了 binding 一支；无自定义 HTTP 客户端，不造轮子。
- 对应扩展点：无新页面 / 无新权限码 / 无新端点 / 无新 D1 迁移 / 无新 CLI 命令 / 无 i18n 文案。
- 分层约束：改动全在 `src/server/pi/` + `src/env.d.ts`（server 层绑定/运行时）+ 配置（`wrangler.jsonc` / `.dev.vars`）。`PiAssistant` 与 `providers` 同层互相引用不越界；不改 client/shared，符合 AGENTS.md §3 三条铁律。
- 上游隔离：新工厂函数放 `src/server/pi/` 新文件或 `providers.ts` 导出；`PiAssistant.ts` / `providers.ts` 只插行级改动。架构决策见 ADR-0081（先写后引用）。

## 影响面

- 预计改 6 个文件：`src/server/pi/PiAssistant.ts`（1 处装配 + 日志）、`src/server/pi/providers.ts`（1 处装配 + 日志 + 工厂导出或新文件）、`src/env.d.ts`（2 处 interface）、根 `wrangler.jsonc`、`wrangler.template.jsonc`（manage 生成实例的模板）、本地实例 `wrangler.jsonc`。本地 `.dev.vars` 加 1 行凭据（gitignore）。
- 不改生产行为：生产 vars 为空 → binding，与改动前一致。
- API 规范真源不动（无端点/schema 变化）。
- D1 查询：无新增查询；`accountId` 取 env 现成值，不查库。

## 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行为凑证据运行 `yarn test` / `typecheck` / `check` / 构建 / dev server。
- [ ] 写出对应测试（不运行），**工厂判据 5 条边界**逐条断言：
  1. token `""` + accountId 有值 → 选 binding（不走 REST）
  2. token 非空 + accountId 非空 → 选 REST（`createAI` 拿到 `{accountId, apiToken}`）
  3. token 非空 + accountId `""`/`undefined` → **抛错**（不回落 binding，D7/A2）
  4. token `" tok "`（首尾空格）→ 工厂 `.trim()` 后传，`Bearer tok`（无双空格，D7/A3）
  5. 两处装配点都走工厂：`providers.ts:156` 与 `PiAssistant.ts:55` 各 **1** 处调用，无裸 `createAI({binding})` 残留（grep 命中 0）
- [ ] 只读探针数字已记录：本地重启后 `piDebug` 日志 `PiAssistant.construct.transport=rest`、`buildModels.transport=rest`；生产/无 token 时为 `binding`；REST URL 实测 **111 字节 / 9 段**、host `api.cloudflare.com`、模型 id **25** 字符不含 `? # 空格`。
- [ ] 浏览器实测（用户侧）：本地下拉选「Workers AI（默认）」发消息，约数秒返回正常回复、`runFailure=null`（对比改动前 98 秒 `model_error`）；带 tools 请求 REST 200（实测 8.5 秒）；第三方模型与生产行为回归确认不变。
- [ ] `git diff --check` 无输出。

## 完成记录（做完后补，必须绑真实证据）

- 实际改动文件（本任务落点：5 改 + 2 新增 + 1 本地配置）：
  - 改：`src/env.d.ts`（两 interface 各 +1 字段块）、`wrangler.jsonc`（vars +1 键）、`src/server/pi/PiAssistant.ts`（import + 装配 + 日志 3 处）、`src/server/pi/providers.ts`（import + 装配 + 日志 + 注释 4 处）、`.microfeed/instances/ctwh-881019-xyz/wrangler.jsonc`（vars +1 键，gitignore）
  - 新增：`src/server/pi/ai-transport.ts`（`createPiAI` 工厂）、`tests/unit/pi-ai-transport.test.ts`（5 条）
  - 本地配置：`.microfeed/instances/ctwh-881019-xyz/.dev.vars`（追加 1 行注释占位，**未写真实 token**）
- 证据（真实可复核）：
  - `git diff --stat`（vs HEAD，**含前序 ADR-0082 累积**，非本任务全量）：`env.d.ts` 18+、`PiAssistant.ts` 189、`providers.ts` 201、`wrangler.jsonc` 7；本任务实际为行级插入
  - 只读探针 `.scratch/pi-transport-dual-channel/probe.txt`：裸 `createAI({binding` 残留 **0**、`createPiAI(env)` **2** 处、`env.d.ts` 声明 **2**、wrangler vars 空默认 **3** 文件（根 + 模板 + 实例）、测试 `it` **6**、`git diff --check` EXIT=**0**；REST URL **111** 字节 / **9** 段 / model **25** 字符；`.dev.vars` 真实值行 **0**、gitignore 命中
  - 测试源码：`tests/unit/pi-ai-transport.test.ts` 6 条边界（binding / rest / token 无 accountId 抛 / token 纯空格 trim→binding / accountId 纯空格抛 / token 带空格 trim 透传）
  - **门禁未运行**（用户未触发；测试只写不跑，符合 §0）
- 结果：5 张工单按序执行完毕，一次通过，未触发编译/一致性异常；顺手同步 1 处过时注释（`providers.ts:190` 的 `createAI`→`createPiAI`）。第三方 `createProvider` / fallback / `prefModelApplied` / 模型 id 未动，ADR-0082 的 `createModels({credentials})` 装配点未触碰。
- **code-review 双轴审查后循环修复 3 处**（Standards 2 硬违规 + Spec 1 半实现；Spec D1-D7 七项核准 7/7 通过）：
  - ① **`wrangler.template.jsonc` 缺 `PI_CLOUDFLARE_API_TOKEN`（Standards 硬违规，最重）**：manage 用该模板生成实例，模板缺键则重生成后实例丢键 → 本地 `.dev.vars` 键被 wrangler 过滤 → 回落 binding → 本地 500 复发。已在模板 vars 加空默认（现根 / 模板 / 实例三处齐）。
  - ② **A3 硬约束无测试钉住（Spec 半实现）**：原测试只证 trim→空（纯空格→binding），未证 trim→非空值透传。已加第 6 条 `vi.mock` createAI 断言 `token=" tok ",accountId=" acc "` → `toHaveBeenCalledWith({accountId:"acc", apiToken:"tok"})`（trim 后原值）。
  - ③ **黑话 + 命名**：测试注释「钉住四件事」改「覆盖四件事」；`providers.ts` 的 `ai.ai.provider` → `aiHandle.ai.provider`（可读性）。
  - 文档同步：ADR 改动面 + plan 影响面补 `wrangler.template.jsonc`（5→6 文件）；测试条数 5→6 同步到工单/探针/plan。
- 遗留：
  - 门禁 `.microfeed-gate-subset` 未跑（用户手动触发）
  - 本地 `.dev.vars` 真实 token 未填（用户手填后 `transport=rest` 才生效；留空仍走 binding）
  - 浏览器实测（`transport=rest` + 正常回复）未做（用户侧）
  - `src/worker-configuration.d.ts` 的 `ProcessEnv` Pick 仍是旧清单（生成产物，不手改；重生成后含新键，手写 `env.d.ts` 已兜类型）

> ⚠️ 状态标 ✅ 已完成前，上面「证据」必须有真实内容。没有证据 = 虚假报备，会被 `/process-log-audit` 抽查打回。
