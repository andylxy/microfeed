---
title: Pi 助手模块
description: 后台「信息管理助手」——AI 对话 / 记忆 / 任务 / 笔记 / 定时提醒五功能，数据在 D1 与 Durable Object 双轨存放，并支持名录外第三方 AI 提供商故障切换（ADR-0077）。
---

Pi 是后台内的**独立模块**（`/[adminPath]/pi`），用 Pi agent 承载对话、记忆、任务、笔记、定时提醒五件事，
定位是「后台信息管理助手」——不与任何真实 IM 平台对接，也不出现在公开站、`api/v1`、App 端点里。

它与 microfeed 既有模块并行共存：不读 `items` / `channels` / `settings`，不被 App 链路感知，
改本模块不影响任何已有页面。

## 五功能与数据载体

| 功能 | 做什么 | 数据在哪 |
| --- | --- | --- |
| 对话 | 与 agent 多轮对话，21 个工具可读写记忆 / 笔记 / 任务 / 提醒 | Durable Object 内 SQLite（transcript / inbox / tasks） |
| 记忆 | 长期事实（fact），支持分类、冲突评审、纠错与 supersede 链 | `pi_fact` / `pi_fact_review`（D1） |
| 笔记 | 带标题与项目的结构化笔记，可按全文检索 | `pi_note`（D1） |
| 任务 | 待办与截止时间，可标记完成 | `pi_task`（D1） |
| 定时提醒 | 规则式定时任务，cron 扫描触发，规则变更需人工确认 | `pi_rule` / `pi_rule_run` / `pi_pending_action`（D1） |

**两库物理隔离**：D1 存账号级共享数据与元数据，DO 存单个会话的对话本体，两者互不 join、互不迁移。
这个切分是刻意的——per-session DO 看不到别的会话，而提醒需要跨会话全局扫描；反过来把五功能全塞进一个 DO
会让快照恢复后 N 行元数据对应 0 条对话，多账号隔离失效。

## 数据表与快照归属（11 张）

| 表 | 内容 | 快照归类 |
| --- | --- | --- |
| `pi_session` | 会话元数据（标题、`last_operation_id`、`transcript_epoch`） | durable |
| `pi_fact` | 记忆事实 | durable |
| `pi_fact_review` | 事实冲突评审 | durable |
| `pi_note` | 笔记 | durable |
| `pi_task` | 任务 | durable |
| `pi_rule` | 提醒规则 | durable |
| `pi_action_log` | 自动写审计流水（2000 条上限，可回滚） | durable |
| `pi_rule_run` | 规则执行记录（按 `started_at` 淘汰到 500 条） | ephemeral |
| `pi_pending_action` | 待人工确认的规则变更（14 天 TTL） | ephemeral |
| `pi_usage_daily` | 按 UTC 日累加的用量计数 | ephemeral |
| `pi_ai_provider` | 名录外 AI 提供商配置 | ephemeral |

归类判据是「跨快照边界还有没有意义」：用户自建内容与审计流水要带走；
执行记录、过期提议、当日计数属于运行态；`pi_ai_provider.api_key_ref` 指向**本部署自己的**
Cloudflare Secret，换站后解不开，所以只带走配置会得到一堆连不上的行，归 ephemeral。

`pi_fact_fts` / `pi_note_fts` 是 FTS5 派生索引（external content + 6 个触发器），
随时可从主表重建，按 `ITEM_SEARCH_VIRTUAL_TABLE_PREFIXES` 前缀剔除，**不进快照**。

## 模型与配额

默认模型由两份 wrangler 配置的 `vars.PI_MODEL_ID` 决定（唯一真源，代码只读 `env.PI_MODEL_ID`，空值直接抛错），
当前值 `@cf/zai-org/glm-4.7-flash`。

| 项 | 数字 |
| --- | --- |
| 免费额度 | 10,000 Neurons/天，每个 UTC 日 00:00（GMT+8 08:00）重置 |
| 推理限速 | 300 rpm（模型推理限速，不是 Worker HTTP 限速）；付费档 20 / 50 rpm |
| 按 21 工具口径可跑轮数 | 83–217 轮/天（schema token 数未实测，见 `deploy-verify.md` §4） |
| 实际请求速率与限速之比 | 0.1507 次/分钟 vs 300 rpm → 余量 1,991 倍，**配额先于限速成为瓶颈** |
| 单轮上限 | `maxTurns=12` 触发 `unanswered` + `reason: turn_limit`；提示词上限 `PI_PROMPT_MAX_LENGTH=8000` |
| 长任务 | 单次 alarm 15 分钟，每 10 分钟换 alarm；单模型流超过 15 分钟被截断 |

额度耗尽时的行为取决于调用方：定时规则的 `agent_prompt` 走 `callWithFallback`，会按优先级切到
下一家；对话主链路只把启用的提供商注册进 `PiHarness` 的 model registry，**是否跨 model 自动重试
取决于 PiHarness 自身**，未实测（见「未验证项」）。全失败返回 `allProvidersFailed` 502，
记忆 / 笔记 / 任务 / 提醒的 CRUD 不受影响。

## 名录外 AI 提供商（D7）

第 1 顺位固定是 Workers AI（`env.AI` 绑定）。第三方按 `priority ASC, id ASC` 依次接管。
D7 新增的是一层 provider 装配（`createProvider` + 自建 registry），调用层本身仍是 PiHarness；
原方案「不另造调用层」「不写 try/catch 兜底」两条红线已被 ADR-0077 正式推翻。

### 失败切换规则

| 上游返回 | 处理 |
| --- | --- |
| 429 / 500 / 502 / 503 / 504 | 切下一家 |
| 超时、网络错误（无 status） | 切下一家 |
| 400 / 401 / 403 及其它 4xx | **立即抛**，不切 |
| 其它 5xx（501 等）与无 status 的未知错误 | 保守不切（可能已在别处扣费） |
| 全部失败 | 502 `errors.pi.allProvidersFailed`，`reason` 聚合每家的失败信息 |

循环上限 = 启用中的提供商数量，不会无限重试。切换仅限 `PI_PROVIDER_RETRYABLE_STATUS`
那张表加超时/网络错误，表外的 5xx 一律不切。

### 密钥配置流程

`api_key_ref` 只存 Cloudflare Secret 的**名字**，明文密钥不入 D1、日志、i18n、审计（全仓 0 处）。

1. 在 Cloudflare 侧建 Secret，例如 `wrangler secret put PI_KEY_DEEPSEEK`（名字须匹配 `/^[A-Za-z_][A-Za-z0-9_]{0,99}$/`，即字母数字下划线、1–100 字符）。
2. 后台「Pi 助手 → AI 提供商」新建一行：填名称、`base_url`（**仅 https**）、模型 id、接口类型（OpenAI Completions / Anthropic Messages）、优先级（1–999），`api_key_ref` 填第 1 步的 Secret 名。
3. 启用该行。启用时若 Secret 不存在，接口返回 500 `errors.pi.providerConfigInvalid`（请求本身合法，缺的是部署侧配置）。
4. `agent_prompt` 定时规则触发时按优先级尝试；失败原因写入该行的 `last_error`，可在同一页面查看。
5. 停用不校验 Secret 与 URL——Secret 被删掉、URL 被改坏的旧行也必须停得掉。

`base_url` 有 SSRF 防线：必须是 `https`、不带用户名密码；hostname 去尾点后拒绝
`localhost`、`*.local`、`*.internal`、`127.*`、`0.*`、`10.*`、`172.16–31.*`、`192.168.*`、
`169.254.*`、`100.64–127.*`（CGNAT）；IPv6 字面量拒绝回环 `::1`、ULA `fc00::/7`、
链路本地 `fe80::/10` 与 IPv4-mapped 前缀。`2130706433`、`0x7f000001`、`0177.0.0.1` 这类
非规范 IPv4 写法由 URL 解析器先归一成 `127.0.0.1`，因此同一套正则即可覆盖。

### PiHarness 兼容性（未验证项）

自建的 provider model 对象能否直接作 `defaults.model` / `setModel()`，官方文档只明示了 `ai(model)`，
**尚未实测**。验证需要 `wrangler dev --remote`（本地 miniflare 没有 `env.AI`）。
若不可用，降级方案是会话走 `createAI()` + `setModel()` 切已注册 provider，普通调用走 `callWithFallback`。

## 快照与恢复兼容性

- **对话本体不随 D1 快照**：DO 内的 transcript 0 条进快照，恢复后 N 行 `pi_session` 元数据对应 0 条对话。
- **旧快照恢复会硬失败**：恢复一份不含 `pi_*` 表的快照时，校验阶段直接抛 `Restored D1 is missing tables: …`，
  不会静默恢复出一个半残站点。
- **新快照恢复后的守卫**：`last_operation_id` 非空但 `watch()` 读到 0 条 → 409 `errors.pi.transcriptMissing`，
  界面提示「对话已因快照恢复丢失」；`transcript_epoch`（会话创建时的毫秒时间戳）与 DO `meta` 表的 `epoch` 比对是第二判据。
- **回滚限制**：Pi 1.5 写出的会话存储，1.4 读不了。坏部署只能前进修复，N 个会话回滚后 100% 不可读。

## 权限

复用两枚专属码，页面与接口分开：

| 码 | 管什么 |
| --- | --- |
| `content:pi:read` | 打开 Pi 页面、看对话 / 记忆 / 笔记 / 任务 / 提醒 / 审计 / 用量 |
| `content:pi:manage` | 写操作（改配置、确认待办动作、回滚审计），以及 AI 提供商的新建 / 修改 / 启停 / 删除 |

`EDITOR_PERMISSIONS` 不授予这两码 → 4 个非 super_admin 角色默认看不到 Pi 页面；
`super_admin` 靠 `*` 放行。30 个 ajax 文件共 48 个 handler，每个各自 `requireRbac`——
`middleware.ts` 对 ajax 路径直接放行，没有中央兜底。

## 工具面与写库策略

对话 21 个工具 = 5 个直接写库（同 `db.batch` 记 `pi_action_log`，可按 log id 回滚）+ 14 个只读 + 2 个规则特例
（`proposeRuleChange` / `proposeTaskComplete` 走 `pi_pending_action`，人工确认后才生效；`proposeRuleChange` 带 `target_version` SHA-256 与 14 天 TTL）。

审核员低频到场（1 天到 1 周）时，自动写策略的期望错误状态时长 = 审核间隔 T × 误写率 p。
补偿靠三条机制缺一不可：审计日志、按 log id 回滚、异常 flag 筛选。**没有前置拦截**。

## 未验证项（如实标注）

以下需要部署后或 `wrangler dev --remote` 才能确认，本模块不宣称已实测。
**逐条验证步骤见 `docs/pi/deploy-verify.md`**。本地已验 3 项（2026-11-17）：默认 AI 静态配置一致性、
自建 provider model 可被 pi-ai 调用、名录外第三方真实连通性（第三方走标准 HTTP，不依赖 `env.AI`，
本地即可真调用）；其余需远程：

1. 真实模型调用（本地 miniflare 无 `env.AI`）。
2. PiHarness 完整对话链路是否接受自建 provider model（缺数据项；「自建 model 可被 pi-ai 调用」这半
   已本地验，剩「作 `defaults.model`/`setModel()` 走完整对话」需 dev）。这条同时决定**对话主链路能否在
   429 时自动切到第三方**：`callWithFallback` 目前只接在 cron 的 `agent_prompt` 规则上，
   对话侧仅把启用的 provider 注册进 registry，跨 model 重试取决于 PiHarness 自身。
3. ~~名录外提供商的真实连通性~~ ✅ 已本地验（sensenova-6.8-flash-lite，走 HTTP 真调用返回正文）。
4. 19 个工具的 schema 精确 token 数、以及误写率 p 的实际取值。
5. Pi 1.5 的 1 秒流式丢失窗口、30 秒后台任务心跳、15 分钟 alarm 上限的实际表现。
6. cron 实际触发间隔（依赖部署环境，最坏延迟 59 秒）。

## 相关

- 开发手册（架构参考 + 加工具操作 + 开发规范 RED LINE，三合一）：`docs/pi/agent-handbook.md`
- 多 agent 会话身份（ADR-0096）：`docs/novel-cms/adr/0096-pi-multi-agent-session-identity.md`
- 加工具/扩展立项模板（复制即填的骨架）：`docs/pi/pi-tool-template.md`
- ADR-0077：`docs/novel-cms/adr/0077-standalone-pi-module.md`
- 技术规范：`.tasks/2026-11-09-pi-ai-module-spec.md`
- 部署验证清单：`docs/pi/deploy-verify.md`
- 权限模型：`docs/zh/14-authorization-data-model.md`
- 新增模块范式：`docs/zh/09-new-module.md`
