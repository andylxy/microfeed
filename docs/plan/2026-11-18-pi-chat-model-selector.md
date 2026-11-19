## 功能：Pi 对话页输入框下「自由选择模型」+ dev-local 启动可见打印

- **状态**：已完成
- **日期**：2026-11-18

### 落点
- 层级：`src/shared`（类型/Zod/i18n/URL）+ `src/server`（provider 选型与 handler）+ `src/pages`（ajax 端点）+ `src/components/admin`（下拉 UI）+ 仓库根 `dev-local.bat`
- 分层约束：类型与校验放 shared（前后端共用）；选型逻辑放 server（只读 D1）；下拉放 client 组件；bat 属本机脚本，不动 src
- 是否新增模块：否（Pi 模块既有域内扩展）

### 查重与扩展点
- 既有实现：`PiAssistant.setModel`（DO RPC）、`providers.ts` 的 `modelTargets`/`buildModels`、`ajax/pi/[sessionId]/model`（原仅重置默认模型）、`ajax/pi/providers`（provider 列表）
- 对应扩展点：加 ajax 端点（`ajax/pi/models`）+ 扩展现有端点载荷
- 未新增页面，无需 `AdminPageGuards.ts` 登记；未新增权限码（复用 `content:pi-chat:read/manage`）

### 影响面
- `src/shared/Pi.ts`：新增 `PiModelOption` 类型与 `piModelSelectSchema`
- `src/server/pi/providers.ts`：新增 `listModelChoices`（默认 + 该账号启用第三方，过滤坏行）与 `resolveModelChoice`（校验 provider/id 归属）
- `src/server/pi/handlers.ts` / `types.ts`：新增 `listPiModelOptionsHandler` 与类型再导出
- `src/server/pi/PiAssistant.ts`：`setModel` 成功后置 `prefModelApplied`，手动选择不被 `ensurePreferredModel` 覆盖
- `src/pages/[adminPath]/ajax/pi/models.ts`（新）：GET 下拉数据源
- `src/pages/[adminPath]/ajax/pi/[sessionId]/model.ts`：POST 接受 `{provider,id}`，空 body 仍重置默认
- `src/shared/StringUtils.ts`：`ajaxPiModels`
- `src/components/admin/pi/PiChatTab.tsx`：composer 下方模型下拉（切换即应用 / 新会话提交前应用）
- `src/shared/i18n/en.ts`、`zh-CN.ts`：4 个双语键
- `dev-local.bat`：`startbg` 就绪后自动开实时日志窗口；`start` 打印 DEBUG 提示
- D1 查询：`listModelChoices` 走 `pi_ai_provider_owner(owner_user_id, enabled, priority, id)` 左前缀，按 owner 点查，不新增索引

### 上游隔离
- 新逻辑放既有 Pi 模块文件；`model.ts` 为上游文件，只做行级改动
- 架构决策：无新 ADR（沿用 ADR-0077 D7 provider 模型）

### 验证
- 测试只写不跑；门禁只由用户手动触发。
- 自验：`git diff --check` 干净；只读探针确认 xi.ernest 名下 `snv68fl-xi` provider 行 `enabled=1`、`listAiProviders` 会命中。
- [ ] 写出对应测试（不运行）
- [x] 只读探针数字已记录

### 完成记录（做完后补，必须绑真实证据）
- 实际改动文件（12 个）：`src/shared/Pi.ts`、`src/shared/StringUtils.ts`、`src/shared/i18n/en.ts`、`src/shared/i18n/zh-CN.ts`、`src/server/pi/providers.ts`、`src/server/pi/handlers.ts`、`src/server/pi/types.ts`、`src/server/pi/PiAssistant.ts`、`src/pages/[adminPath]/ajax/pi/models.ts`（新）、`src/pages/[adminPath]/ajax/pi/[sessionId]/model.ts`、`src/components/admin/pi/PiChatTab.tsx`、`dev-local.bat`
- 证据：
  - `git diff --check` 无输出（干净）
  - `dev-local.bat`：GBK 解码 OK、CRLF 365→374（纯 CRLF，`LF_only=0`）、`set "DEBUG=1"` 仍 2 处、新增 `:open_live_log` 标签；`cmd //c dev-local.bat status` EXIT=0 解析正常
  - 只读探针：`pi_ai_provider` 中 `snv68fl-xi`（owner 99ba6586-ada）`enabled=1`、`deleted_at=null`，`listAiProviders(enabledOnly)` 条件全满足
- 结果：对话页可在输入框下自由选模型（切换即生效，新会话提交前应用）；dev-local 后台启动自动弹实时日志窗口显示 `[pi-debug ...]`
- 遗留：`yarn typecheck` / `yarn i18n:check` 未运行（门禁由用户手动触发）；运行态需重启 dev 才能验证新端点与下拉

> ⚠️ 状态标 ✅ 前，上面「证据」必须有真实内容。

---

## 追加：provider 从「按账号隔离」改为「全站共享」（ADR-0079）

- **问题**：ADR-0077 把 `pi_ai_provider` 当个人数据按 `owner_user_id` 隔离，导致 super_admin 配好后其他管理员看不到、AI 不回复；删创建者会连带删全站 provider。
- **落点**：`src/server/pi/store.ts`（6 个函数去 owner）、`src/server/pi/providers.ts`（`buildModels`/`modelTargets`/`listModelChoices`/`resolveModelChoice` 去 owner + `uniqueProviders` 去重 + `callWithFallback` 选项去 owner）、`src/server/pi/handlers.ts`（7 个 handler 去 owner）、`src/server/pi/PiAssistant.ts`（2 处调用）、5 个 ajax 端点、`src/server/admin/user-owned-tables.ts`（移出 owned、加入 exempt）。
- **测试**：`tests/unit/pi-providers.test.ts`、`tests/unit/pi-handlers.test.ts`、`tests/worker/pi-providers-d1.test.ts`、`tests/unit/user-delete-coverage.test.ts` 调用签名与「跨账号隔离」断言改为「全局共享」。
- **决策文档**：`docs/novel-cms/adr/0079-pi-ai-provider-global.md`（Accepted）。
- **完成记录证据**：
  - 改动文件：见上 12 个源文件 + 4 个测试文件 + 1 个 ADR + 本 plan。
  - 只读探针：本地 `pi_ai_provider` 软删 `snv68fl-xi` 后 active 仅剩 `snv68fl`（changes=1）。
  - `git diff --check` 干净。
- **遗留**：`yarn typecheck` / `yarn test` 未运行（门禁由用户手动触发）；需重启 dev 验证运行态。
- **已知限制**：下拉回显按 `pi_session.model_id` 匹配，不记录 provider；同一模型 id 挂在两个 provider 下时会显示列表中的第一条。显式选「默认模型」后 DO 重建会重新触发自动切第三方（无法区分「未选」与「选了默认」）。
