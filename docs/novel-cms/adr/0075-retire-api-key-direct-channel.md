# ADR-0075: 下线 API Key 直连鉴权通道与 API 管理后台

后台曾提供一整套「API 管理」界面（`/admin/…/api/` 概览、`api/auth` 凭证管理、`api/settings` 访问开关、`api/explorer` 文档），支撑两种互不相同的对外凭证：**API Key**（`api_keys` 表，`mf_` 前缀，靠自带 scopes 授权）与 **OAuth 客户端授权**（`oauth_client` / `oauth_connection` / `oauth_access_token`，靠 `verifyOAuthAccessToken`）。此外还有第三条凭证通道——**登录凭证**（`ext_login_credentials`，`mflc_` 前缀，由用户页/账户页创建，授权复用该用户的 RBAC 角色），它从不经过 `api/auth` 界面。

运营决定不再对外提供 API Key 直连集成，凭证一律以用户页创建的 `mflc_` 登录凭证为主通道。本决策据此**关闭整条 API Key 直连鉴权通道**（管理界面 + CRUD 端点 + 鉴权分支 + 查表函数），**保留** `api/explorer` 文档页、OAuth 客户端授权通道与 `mflc_` 凭证通道。

- 状态：Accepted（2026-11-11 实施）
- 关联：ADR-0008（移除签名调用）、ADR-0009（API 复用后台 RBAC 码，退役 `api:*` 前缀）、ADR-0047（API Key 明文不入库）、ADR-0049（审计归属）
- 证据：`api/auth` 页面的 `ApiAuthenticationApp` 是 API Key 与 OAuth 客户端的唯一管理界面；`updateApiAccessSettings` 全仓唯一调用点是 `ajax/api/settings.ts`；`lookupApiKeyBySecret` 全仓仅 `access.ts` 与 `api-keys.ts` 自身引用。

## 决策

1. **只下线 API Key 通道，不碰 OAuth 客户端授权**：`api/auth` 页面同时管理 API Key 与 OAuth 客户端，但 OAuth 客户端授权被账户页「已授权应用」复用（`account/index.astro` + `ajax/account/app-access/*` + `api/oauth/consent` + `OAuthConsentApp`）。因此删除范围限定在 API Key 的界面、端点与鉴权代码，OAuth 全套表与 `verifyOAuthAccessToken` 路径原样保留。
2. **删掉 `access.ts` 的 API Key 鉴权分支**（原 `decideLegacyApiRequest` 中 `lookupApiKeyBySecret` 命中后的 keyRow 判定段），**保留** `verifyOAuthAccessToken` 分支与它前面的 `builtInAdminAuthEnabled` 闸门。API 凭证从此只剩 OAuth access token 一种；`providedApiKey`（解析 Bearer / `x-microfeedapi-key` 头）保留，因为 OAuth token 仍从同一处读取。
3. **`api-keys.ts` 收缩为 settings 读写**：仅保留 `readApiAccessSettings`（`access.ts` / `reference.ts` / 账户页依赖）与 `updateApiAccessSettings`（测试铺数据）。删除 `listApiKeys` / `findApiKey` / `lookupApiKeyBySecret` / `apiKeyExists` / `createApiKey` / `renameApiKey` / `rotateApiKey` / `revokeApiKey` / `ApiKeyNameConflictError` 及其私有辅助（`apiKeyFromRow` / `apiKeyHashAndHint` / `normalizeApiKeyScopes` / `normalizeApiKeyName` / `generateApiKey` / `removeLegacyApiKeyStatement` / `isUniqueConstraintError`）。
4. **下线三个后台页面与其端点**：`api/`（概览）、`api/auth`、`api/settings` 三页 + `ajax/api/keys/*` 与 `ajax/api/settings` 端点 + 五个仅服务于它们的组件（`ApiOverviewApp` / `ApiAuthenticationApp` / `ApiSettingsApp` / `ApiDocsLinks` / `ApiTryIt`）。`api/explorer` 与 `api/oauth*` 保留。
5. **权限码 `system:api:manage` 保留**：`api/explorer` 页面仍靠它做页面守卫并在侧栏长出 API 菜单，故 `Constants.ts` / `rbac/seed.ts` 不动，也不需要清理权限码的 migration。仅从 `AdminPageGuards` 摘掉三条下线页面的守卫项，`AdminApiNavigation.ADMIN_API_PAGES` 收缩为只剩 `explorer`。
6. **不物理 DROP `api_keys` / `ext_api_key_owners` 表**：鉴权分支删除后这两张表不再被读取（`ext_api_key_owners` 仍被删账号清理逻辑 `rbac-handlers.ts` / `user-owned-tables.ts` 引用）。保留表结构、停用读写，存量 Key 自然失效（查表代码已不存在）。物理清数据若将来需要，另出独立 `cleanup` migration 再评审。
7. **`api/explorer` 的死链改为纯文字**：`ApiExplorerApp` 原本在「API 未启用」时链到 `api/settings`、在「无凭证」时链到 `api/auth`，这两个目标页下线后会 404。改为纯文字提示，去掉跳转。

## 考虑过的选项

- **整页删除 `api/auth` 含 OAuth 客户端管理**：不选。OAuth 客户端授权是账户页「已授权应用」的后端，删掉会打断用户查看/撤销第三方授权，与「只下线 API Key 通道」的诉求不符。
- **保留 API Key 鉴权分支、只删管理界面**：不选。留一条无法再创建/吊销凭证的鉴权路径，等于留一个只减不增、无法运营的暗通道；既然凭证以 `mflc_` 为主，直连 Key 通道应整体关闭。
- **物理 DROP `api_keys` / `ext_api_key_owners`**：不选。DDL 难逆，且 `ext_api_key_owners` 仍被删账号清理路径引用；停用读写即可达成目标，无需承担删表风险。
- **连 `api/explorer` 一起下线**：不选。explorer 是 OpenAPI 文档的交互视图，本身不依赖 API Key 存活，保留它不 reintroduce 已删通道。
- **保留 `ajax/api/settings` 端点作为开关兜底**：不选。它是「API 管理」功能的一部分，单独留一个无界面的写端点只会留下无人使用、却仍可改动对外 API 可见性的攻击面；接受开关冻结。

## 后果

- **API Key 直连通道关闭**：持有存量 `mf_` Key 的第三方调 `/api/v1/*` 将得到 401（查表代码已删）。当前无在用 Key 时零影响。
- **OAuth 客户端授权、`mflc_` 凭证、App 端点、对外 API 本体、Pages / Site-files 后台功能均不受影响**：0 个 OAuth 端点、0 张 OAuth / 凭证表被删。
- **对外 API 启用开关（`settings.enabled`）与公开文档开关（`publicDocsEnabled`）冻结**：`updateApiAccessSettings` 不再有生产调用点，当前值长期生效；若需切换只能改库。
- **侧栏 API 菜单收缩为单一 `explorer` 子项**，权限码与菜单挂载点不变。
- **测试面**：`tests/worker/api-foundation.test.ts` 的 API Key CRUD 用例随函数删除。`tests/worker/api-access-log.test.ts` 整体删除——它的用例全部铺 `createApiKey` 数据、断言 api-key 通道的归属（key-id 解析、`apikey:<id>` 回退、`ext_api_key_owners` 反查），随该通道关停一并失效，无 OAuth / 凭证对应用例可迁移。存活的审计归属覆盖本就在别处：凭证通道在 `tests/worker/login-credential.test.ts` 的 "api access audit"（`writeApiAccessLog` 写 `ext_api_access_log`，`api_key_id` 恒 null / `credential_id` / `granted` / `status`），OAuth 通道判定在 `tests/worker/auth.test.ts`。`attribution.apiKeyId` 自此恒为 null。
