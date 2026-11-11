# ADR-0076: 下线 `/api/v1/*` 对外内容端点与契约文档面

ADR-0075 关闭了 API Key 直连通道后，对外凭证收敛到 OAuth 客户端授权与 `mflc_` 登录凭证。运营现决定**不再对外提供任何编程式内容读写接口**：本实例退为「纯自有客户端内容站」（Web 前台 + 移动 App）。本决策据此下线整条 `/api/v1/*` 对外端点与其契约文档面（OpenAPI / llms.txt / 后台 explorer），**凭证体系（OAuth 客户端授权 + `mflc_` 凭证）暂留不删**（见 §5 的遗留矛盾）。

- 状态：Accepted（2026-11-11 拍板：OAuth 走 §5(a) 严格暂留，`system:api:manage` 走 §6(a) 连带清理）
- 关联：ADR-0006（content read API）、ADR-0008（移除签名调用）、ADR-0009（API 复用后台 RBAC 码）、ADR-0047（API Key 明文不入库）、ADR-0051（退役站点搜索）、ADR-0074（App 端点切独立模块表）、ADR-0075（下线 API Key 直连通道）
- 证据：`/api/v1/*` 在 `src/pages`、`src/components`、`src/layouts`、`src/server/tcm`、`src/pages/api/AppBookRequest`、`src/pages/api/app` 中**零消费方**（grep `api/v1` 无内部调用）。前台 SSR 直接调 service 层；移动 App 走独立的 `/api/AppBookRequest/*` + `/api/app/*`（ADR-0074）；后台 CRUD 走平行的 `/[adminPath]/ajax/*`。

## 决策

1. **下线全部 `/api/v1/*` 内容与管理端点**（20 个路由文件，见 §3）：content read 4 条、pages 3 条、site-files 6 条、channels 1 条、media 1 条，外加 `index.astro`（Scalar 文档入口）与 `openapi.json/yaml/html`、`llms.txt`、`llms-full.txt` 契约文档。
2. **下线契约文档面**：`OPENAPI_DOCUMENT`（`src/shared/OpenApiDocument.ts`）及其本地化 `localizedOpenApiDocument` / `localizedOpenApiSchemas` / `OpenApiTranslations.ts`、`API_LLMS_TEXT` / `API_LLMS_FULL_TEXT`（`src/server/api/reference.ts`）、后台 `api/explorer` 页 + `ApiExplorerApp` + `ApiReference` / `ApiReferencePage` 组件。文档失去描述对象，随之删除。
3. **保留 service 层与 schema 真源**：`@/server/pages/service`、`@/server/site-files/*`、`@/server/media/*`、`@/server/channels`、`ApiSchemas.ts` 均被前台 SSR / 后台 ajax / middleware 复用，**原样保留**。下线的是 `handlers.ts`（582 行）与 `content-read.ts`（120 行）里那层「对外 REST 包装」，不是底层能力。
4. **保留凭证体系**：`verifyOAuthAccessToken`（`oauth-access.ts`）、`providedApiKey`、`ext_login_credentials`（`mflc_`）、OAuth 全套表（`oauth_client` / `oauth_connection` / `oauth_access_token` / `oauth_consent`）、账户页「已授权应用」（`account/index.astro` + `ajax/account/app-access/*`）、`api/oauth/consent` 页、`.well-known/oauth-authorization-server`。这些**一行不删**（理由与后果见 §5）。
5. **`system:api:manage` 权限码随之孤儿化**：它当前唯一页面消费方是 `api/explorer`（`AdminPageGuards.ts` + `explorer/index.astro`）。explorer 下线后该码无页面使用。按「加页面 ≠ 加权限码」的反向，应连带从 `Constants.ts` / `rbac/seed.ts` / `RbacPermissionDocs.ts` / `AdminPageGuards.ts` 摘除，并出 migration 清理 `ext_permission_nodes`（PC audience）。**此项需单独确认**：若倾向少动 RBAC，可暂留孤儿码（无页面引用即无实际授权效果），但违反 SSOT。
6. **`access.ts` 的 API 鉴权闸门收缩**：`decideApiRequest` / `decideLegacyApiRequest` / `apiPathDetails` / `integrationSuffix` / `addLegacyApiDeprecationHeaders` 是为 `/api/*` 集成路径服务的鉴权与审计归属逻辑。v1 端点全下线后这些路径不再有 handler 派发。**保留 OAuth 判定函数本身**（`verifyOAuthAccessToken` 在 `oauth-access.ts`，不动），但 `access.ts` 里那套「按路径分流 integration/reference + 写 `ext_api_access_log`」的门面是否保留，取决于 §5 的 OAuth 去留——若 OAuth 暂留，`decideLegacyApiRequest` 仍需可被中间件调用来鉴权（哪怕实际无 handler）。

## 考虑过的选项

- **只下线内容端点、保留契约文档**：不选。文档（OpenAPI / explorer）描述的正是这些端点；端点没了，文档只剩空壳，且 `OPENAPI_DOCUMENT` 是「对外 API 表面唯一事实来源」，留一个描述不存在 API 的契约只会误导。
- **连 OAuth 客户端授权一起下线**：不选（运营明确暂留）。但见 §5 的矛盾。
- **保留 `/api/v1/*` 端点、仅关闭 `settings.enabled` 开关**：不选。ADR-0075 已让 `updateApiAccessSettings` 失去生产调用点、开关冻结；靠一个无法再切换的开关「软下线」等于留一条随时可被改库激活的暗通道，与「不再对外提供」的诉求不符。
- **物理 DROP 相关表**：不选。content read 读的是独立模块表（`book_info` / `book_chapter` / 分类等），它们同时是前台 Web 站与后台的真源，**绝不可删**。下线的只是读取它们的 REST 包装。

## 后果

- **对外编程接口全关**：第三方 / 合作方无法再用 `mflc_` 或 OAuth token 程序化读写 Pages、Site-files、频道、媒体、小说正文。当前无已知在用集成（API Key 已于 ADR-0075 关停、无在用 Key），破坏性变更影响面趋零。
- **站内功能零影响**：前台 Web 站走 SSR + service 层；移动 App 走 AppBookRequest / app 端点；后台走 ajax——三条链路都不经过 `/api/v1/*`。
- **`ext_api_access_log` 审计写入点减少**：v1 集成路径不再派发，相关 access log 写入随之消失（OAuth 若暂留且中间件仍判路径，仍可能有日志，见 §5）。
- **`manage deploy` smoke 测试面收缩**：`content-read-api.test.ts`、`api-foundation.test.ts`、`api-permissions.test.ts`、`pages-site-files.test.ts`、`auth.test.ts`、`public-cache.test.ts`、`login-credential.test.ts` 中行使 v1 端点的用例随端点删除；`openapi.test.ts`、`content-read-catalog.test.ts`、`api-reference.test.ts`、`source-architecture.test.ts` 中针对契约文档 / explorer 组件的断言一并清理。
- **约 20 个路由文件 + 2 个 handler 文件 + 文档面组件删除**，`handlers.ts` / `content-read.ts` 整文件可删（其依赖的 service 层保留）。

## §5 遗留矛盾：暂留 OAuth 与下线 v1 冲突（需拍板）

OAuth 客户端授权的唯一产出是 `mf_oat_` access token，而该 token 在全仓的**唯一验证点**是 `access.ts:386` 的 `verifyOAuthAccessToken(database, apiKey)`，它只被 `decideLegacyApiRequest`（即 `/api/v1/*` 的鉴权闸门）调用。ADR-0075 保留 OAuth 的理由是「它被账户页『已授权应用』复用」——但那复用的是**授权管理 UI**（查看 / 撤销 consent），不是 token 的**调用场景**。

因此 v1 下线后：

- 账户页「已授权应用」仍能查看 / 撤销第三方授权（UI 保留）；
- 第三方仍能走 consent 流程签发新 token；
- **但签发出的 token 再也调不通任何端点**（`/api/v1/*` 已删，token 的唯一验证点随之失去派发目标）。

即 OAuth 沦为「可签发、可管理、但无处可用」的空转通道。两个处理方向：

- **(a) 严格按「暂留」执行**：OAuth 代码 / 表 / UI 全保留，接受它暂时无处可用。将来若重启对外 API 再启用。风险：留一条看似可用、实则空转的授权面，违反「不留只减不增的暗通道」原则（ADR-0075 曾据此关停 API Key）。
- **(b) 连带下线 OAuth 客户端授权**（另出独立决策，不在本 ADR 范围）：更彻底，但运营已明确「暂留」，且涉及账户页 UI 与 better-auth oauth provider 配置，影响面更大。

本 ADR 按 **(a) 暂留** 编写拆除清单（**2026-11-11 已确认走 (a)**）；若将来改选 (b)，OAuth 相关保留项从 §决策 4 移除，并追加 better-auth `oauthProvider` 配置与账户页「已授权应用」的下线范围。

## §6 权限码 `system:api:manage` 处理（需拍板）

- **(a) 连带清理**（推荐，符合 SSOT）：从 `Constants.ts` PERMISSION_CODES、`rbac/seed.ts`、`RbacPermissionDocs.ts`、`AdminPageGuards.ts` 摘除，出 PC audience 的 cleanup migration 清 `ext_permission_nodes`。`yarn rbac:gen` 一码一份迁移，需顺延编号。
- **(b) 暂留孤儿码**：少动 RBAC 与快照，但留下无页面消费的权限码，违反「同一数据单一来源」。

本 ADR 默认按 (a) 编写（**2026-11-11 已确认走 (a) 连带清理**），需出 PC audience 的 cleanup migration。
