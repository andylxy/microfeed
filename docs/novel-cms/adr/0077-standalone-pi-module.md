# ADR-0077: 独立 Pi 模块承载 AI 助手五功能与名录外 provider 直连

运营决定在后台新增独立 Pi 模块，以 Pi agent 为主要载体承载 AI 对话 / 记忆 / 任务 / 笔记 / 定时提醒五功能，作为「后台信息管理助手」（非对接真实 IM 平台）。本决策定下数据载体、写库策略、提醒触发、记忆检索、分期、方案去留与 AI 提供商接入七项（D1–D7），并明确推翻原方案两条红线。

- 状态：Accepted（2026-11-16 拍板，D1–D6 经 grill-with-docs 收敛、D7 名录外直连用户拍板；基线按仓库实测校准）
- 关联：ADR-0061（独立「本草」模块范式）、ADR-0065（独立「方剂」模块范式）、ADR-0069（分类看板退役）
- 依据：`.tasks/2026-11-09-pi-ai-module-spec.md`（技术规范，含 §17 数据完整性核准 45 方向、§18 二次复核 9 处修订）；Cloudflare Agents SDK Pi harness 官方文档（2026-11-03）、`agents@0.33.0` CHANGELOG、Pi Durable 1.5.0 CHANGELOG、Workers AI 模型/定价/限额页
- 前提：审核员 1 天至 1 周低频到场；Pi agent 在后端自主静默处理数据。

## 决策

1. **D1 数据载体**：对话留 Pi DO（Pi harness 天然承载 transcript/inbox/tasks，会话级隔离）；记忆 / 任务 / 笔记 / 定时提醒放 D1 账号级共享表（`pi_*`）。理由：per-session DO 无法跨会话共享 + 提醒需全局扫描；规避「单 DO 装全部 → 快照 0 条 + 多用户隔离破裂」。
2. **D2 提醒触发**：复用现有 1 条每小时 cron + `maintenance.ts` 新增分支扫描 `pi_rule.next_run_at`；0 新增 DO/alarm；最坏延迟 3599 秒；错过 <24h 补 1 次，否则排下一次。（2026-11-21 修订：cron 改为每分钟，最坏延迟 59 秒，见文末「修订记录」）
3. **D3 写库策略（低频审核场景拍板）**：5 个自动写工具直写目标表，同 `db.batch` 记 `pi_action_log`（before_json / after_json / source / flag 5 值含 rollback）+ `bumpUsage`；按 log id 回滚（先比对 `after_json` 防覆盖后续修改）；异常 flag 供审核员筛选。唯一特例：`proposeRuleChange`（提醒规则变更）走 `pi_pending_action` 人工确认（target_version SHA-256 + 14 天 TTL + 条件认领 + 未决互斥 + exactly-once）。原「0 直接写库 + 24h 人工确认」在该场景期望错误状态时长 = T × 100%，改为 C 后 = T × 误写率 p（p<100% 时严格更优），代价是 3 补偿机制缺一不可。（2026-11-23 部分取代：其中「按 log id 回滚」一项由 ADR-0095 D1 退役，改为只读记录 + 照记录人工纠正；同批审计与异常 flag 两项不变。见文末「修订记录」）
4. **D4 记忆检索**：FTS5 派生索引（`pi_fact_fts` / `pi_note_fts`，6 触发器，进 `ItemSearchSql` 前缀+DROP、不进快照）；语义召回 bge-m3 二期默认关。FTS 命中强制 `status='active' AND deleted_at IS NULL`，supersede 链回溯硬上限 50 跳+已访问集合判环。
5. **D5 分期**：一期对话（已有）+ 记忆 + 笔记；二期任务 + 定时提醒 + 审计 + 规则特例 + AI 提供商。
6. **D6 方案去留**：五功能并入 Pi；独立 assistant 方案归档不再执行；权限复用 Pi 既有 2 码（`content:pi:read` / `content:pi:manage`），本模块新增 2 码（`CONTENT_PI_READ` / `CONTENT_PI_MANAGE`）。
7. **D7 名录外 provider 直连**：加后台配置页管理名录外 URL+Key 第三方（不经过 AI Gateway）；统一 `Models` registry 注入 Workers AI（`createAI({binding}).provider`，第 1 顺位）+ N 家第三方（底层 `@earendil-works/pi-ai` 的 `createProvider({baseUrl, auth:{apiKey: envApiKeyAuth}, api: openAICompletionsApi/anthropicMessagesApi, models})`）；`callWithFallback` 按错误分类循环切换（可切 429/500/502/503/504+超时/网络错误，不可切 400/401/403 立即抛，上限=启用 provider 数，全失败聚合 502）。密钥存 Cloudflare Secrets，D1 只存 `api_key_ref` Secret 名；`base_url` 仅 https + 拒绝 8 类内网 hostname 防 SSRF。**正式推翻原两条红线**：§1「不另造调用层」、§10「不写 try/catch 兜底 / 不内置切换档」。保留免费额度优先与 `submit()` operationId 幂等。

## 考虑过的选项

- **单 DO 装全部五功能**：不选。per-session DO 跨会话不可见、提醒无法全局扫描，且恢复快照时 N 行元数据对应 0 条 transcript，多用户隔离破裂（D1）。
- **0 直接写库 + 人工确认（原 D3）**：不选。审核员 1 天至 1 周低频到场，3 天以上 pending 100% 过期；改为自动写 + 事后审计 + 回滚 + 异常标记（D3）。
- **分层 B（低风险自动 / 高风险 pending）**：不选。高风险操作无论对错都延迟 T 生效，期望错误状态时长 = T × 100%；C 方案 = T × p（p<100%）严格更优（D3）。
- **AI Gateway BYOK/alias 接第三方**：不选。官方 BYOK 仅支持名录内 25 家（OpenAI/DeepSeek 等），用户提供的是名录外自填 URL+Key，Gateway 明确不支持；只能走底层 SDK `createProvider` 直连（D7）。
- **Cloudflare `agents` 封装 `createAI()` 直连第三方**：不选。官方封装只路由 4 种 api，第三方强制经 Gateway 且 Worker 不持 key；必须自建 registry（D7）。

## 后果

- **数据载体双轨**：D1 存 11 张 `pi_*` 表（会话元数据 + 账号级共享），DO 存会话级 transcript/inbox/tasks，两库物理隔离、互不 join、互不迁移；快照 fail-open 须守卫（`last_operation_id` 非空 + `watch()==0` → `transcriptMissing` 409，`transcript_epoch` 比对 DO meta 表为第二判据）。
- **横切登记**：新增 `ADMIN_MENU_CODES.PI` + 2 权限码（`PERMISSION_CODES` 61→63、`ext_permissions` 61→63 行、`ADMIN_PAGE_GUARDS` 41→42）；`ext_permission_nodes` 1 page 节点（sort=118、path='pi'）+ 2 code 叶子；`USER_OWNED_TABLES` 16→26（10 张带 `owner_user_id` 的 `pi_*` 表 —— `pi_rule_run` 无该列、经 `rule_id` 从属，不进删号清单）；`SNAPSHOT_TABLES.durable` 50→57 + `ephemeral` +4（11 张 `pi_*` 表全部登记：7 张用户数据进 durable，`pi_rule_run` / `pi_pending_action` / `pi_usage_daily` / `pi_ai_provider` 归 ephemeral）；文档站 glob 15→16；`check-server-layout` WHITELIST 31→32。
- **门禁与生成**：ADR 须先于任何引用落盘（`check-adr.ts` 扫 migrations 注释）；`no_bundle:true` 使 dry-run 的 `notExportedDOs` 检查触发 0 次，DO 导出改用 2 条替代验证（entry.mjs 命名 export + worker 测试绑定断言）。
- **配额**：Workers AI 免费 10,000 Neurons/天（00:00 UTC = GMT+8 08:00 重置）+ 300 rpm（模型推理限速，非 Worker HTTP）；默认模型 `@cf/zai-org/glm-4.7-flash`（Function calling Yes、131,072 tokens、$0.0605/$0.40 per M）。按 19 工具口径 83–217 轮/天耗尽，300 rpm 余量 1,991 倍，免费额度先成瓶颈。
- **Pi 1.5 破坏性变更**：`session.watch()` 取代 `events()`（默认 50 条、增长到 100 后淘汰旧条目）；`entries()` 分页；`pending()` status 仅 queued/running；`submit()` 新增 `whenIdle:"reject"`；`defaults.maxTurns=12` 触发 unanswered + turn_limit；流式写 `persistWithinMs=1000ms` 崩溃丢约 1 秒；`afterFailedRun:"keep"` 排队输入在 idle 时等待。工具 schema 走 `@earendil-works/pi-schema` builder（pi-ai 不再导出 TypeBox `Type`）。
- **安全边界**：3 个既有窗口（middleware 对 auth_user 行存在性 0 校验、权限快照物化滞后、ajax 无中央兜底）写进 ADR；48 个 admin ajax 各自 `requireRbac` 是唯一闸门；明文 key 0 处进 D1/日志/i18n/审计。
- **未验证项**：PiHarness 兼容自建 provider model（缺数据④，需 `wrangler dev --remote` 实测）、名录外实连、真实模型调用、cron 实触间隔、Pi 1.5 流式丢失窗口、afterFailedRun 排队行为。本 ADR 给出数字来源，不宣称已实测。

## 修订记录

### 2026-11-23 修订 D3（回滚原语退役，转 ADR-0095）

**触发原因**：D3 的「按 log id 回滚」上线 6 天真实使用 0 次（本地实例 19 条流水里唯一一次 `rolled_back_at` 非空是 E2E 测试数据），而它占着 180 行并发正确性代码；逐点核对 9 个写审计入口后确认，回滚能救的场景都能人工修回。决策正文与量化对比见 ADR-0095。

**改动**：删除 `rollbackAction` 等 6 个导出、端点 `ajax/pi/audit/[id]/rollback`、handler、`content:pi-audit:manage` 权限码与 `PI_ERRORS.actionRollbackFailed`；页面改管理员全量只读追溯视图（筛选 2 维 → 6 维 + 操作人）。`action-log.ts` 401 → 268 行。D3 的另外两项（同批审计、异常 flag）原样保留。

**状态**：D3 其余部分仍为 Accepted；被取代的那一句以上方括号内标注为准。

### 2026-11-21 修订 D2（提醒触发粒度）

**触发原因**：Talorys 1:1 对齐后，提醒需要支撑「一次性提醒」「周期提醒」「每日摘要」三类；每小时 cron 下 `daily:09:00` 的最坏延迟 3599 秒（用户设 09:00，09:59 才响）。

**改动（全部量化）**：

| 项 | 原值 | 新值 | 影响 |
|---|---|---|---|
| `wrangler.jsonc` crons | `0 * * * *` | `*/1 * * * *` | Worker 调用 24 → 1440 次/天；最坏延迟 3599 秒 → 59 秒 |
| `isDailyMaintenanceDue` | 每小时首轮即执行 | `hour===0 && minute===0` | 每日重活仍 1 次/天（未因 cron 加密变成 1440 次） |
| webhook 对账（`isWebhookReconcileDue`） | 每小时 1 次 | `minute % 5 === 0` | 1440 → 288 次/天 |
| `dueRules` 单 tick 上限 | 200 | 100 | 每条规则 4–5 次 D1 语句 → 400–500 次/子请求，避开 Workers 单次调用 1000 上限 |
| `agent_prompt` 规则 | 无单 tick 上限 | ≤ 20 | AI 调用突发封顶 20 次/分钟 |
| `pi_rule_run` 保留 | 全局 500 | 每规则 200 + 全局 2000 | `every:1` 规则历史从 8 小时 20 分 → 3 小时 20 分，且不再挤掉其他规则 |

**新增表**：`pi_notification`（migration 0211，18 列 / 3 条显式索引 + 主键自带 1 条）；`pi_rule` 加 1 列 `last_status TEXT`（失败只通知一次的去重判据）。两处横切登记同步：`USER_OWNED_TABLES` 26 → **27** 行（`owner_user_id`）；`SNAPSHOT_TABLES.ephemeral` +1（通知指向的 `pi_rule_run` 本身归 ephemeral，故通知同样不跨快照边界）。

**通知语义（1:1 对齐 Talorys `executeAutomation`）**：成功与失败**两条出口都写**通知 —— 提醒到点不产通知等于没提醒，每日摘要不产通知等于没摘要（Talorys 三个 kind 的成功分支各自 `notifications.create`）。失败出口按 `last_status !== 'failed'` 去重，成功出口按 `run_id` 唯一索引幂等；`id = run_id`，一次执行最多一条。正文按 2000 字符截断（`PI_NOTIFICATION_BODY_MAX`）。

**为什么不开新 ADR**：两条判据（是否难以逆转、是否改变模块边界）都不成立 —— cron 改回 `0 * * * *` 即完整回到原行为，通知表是 `pi_*` 命名空间内的增量表，未改 D1/DO 双轨边界。按「ADR 先于引用落盘」的规则，本条以修订记录形式并入，`migrations/0211` 头注释引用 `ADR-0077 D2 修订`。

**状态**：仍为 Accepted。已知未验证项沿用本体最后一条（cron 实触间隔未实测）。
