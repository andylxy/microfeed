# 真源文件清单与逐字段核对路径

目录 `src/shared/ApiExplorerCatalog.ts` 是展示数据的 SSOT，但它自身的数据正确性由下列真源约束。新增条目时按「目录字段 → 真源 → 核对方式」三段查一遍，禁止凭命名猜。行号为 2026-11-15 实测值，会随编辑漂移，以符号名为准。

## 路由与鉴权登记

| 真源 | 位置 | 管什么 |
|---|---|---|
| `src/server/api/access.ts` | `:44` `APP_BOOK_REQUEST_CONTENT_SUFFIXES` | 网关凭证门覆盖的路由集合，是 `auth` 的判定真源 |
| 同上 | `:74` `APP_BOOK_REQUEST_ROUTES` | 全部 AppBookRequest 路由，middleware 据此规范化大小写 |
| 同上 | `:123` `APP_BOOK_REQUEST_ANONYMOUS_ROUTES` | 匿名放行集合 |
| 同上 | `:156` 路由小写映射、`:180` `integrationSuffix()` | 路径归一化与 integration 判定 |
| 同上 | `:204` `apiPathDetails()` | `/api/app/*` 4 条前置分支（`:221` search-permission、`:234` mingci-permission、`:248` version、`:256` announcements），均返回 `kind: "integration", legacy: false` |
| `src/middleware.ts` | 网关入口 | 凭证门、`isIntegrationApiPath` 匿名放行、访问日志与限流 |
| `src/server/api/api-permissions.ts` | `:28` `interface DomainRule`、`:45` `DOMAIN_RULES`、`:142` `requiredCode()`、`:168` `requiredApiPermission()` | 逐路径权限码分发；双码任一门用 `readAnyOf`。**新增 `login-credential` 端点必加一条规则**：`:168-181` 对未登记路径返回 `null`，调用方按拒绝处理（fail-closed，A1），漏登记会让端点返回 403 |
| `src/shared/Constants.ts` | `:274` `PERMISSION_CODES` | 权限码常量表（如 `:308` `APP_NAV_READ`、`:385` `APP_VERSION_READ`、`:386` `APP_ANNOUNCEMENT_READ`） |

三张注册表互斥完备性由 `tests/unit/components/api-explorer-catalog.test.ts:165`（route 集合相等）、`:173`（integration 与 anonymous 互斥且并集全覆盖）、`:188`（auth 与网关 integration 划分一致）守住。

## 测试同步

`tests/unit/api-permissions.test.ts` 有 4 类手工维护的断言，新增端点时按类型补：

| 落点 | 内容 | 条件 |
|---|---|---|
| `:32-41` `CONTENT` 清单 | 8 个内容路由名，`isIntegrationApiPath` 与 fail-closed 循环都遍历它 | 新增内容端点必加 |
| `:42-46` `ANONYMOUS` 清单 | 3 个匿名路由名，断言不走 integration 路径 | 新增匿名 / 自验端点加 |
| `:65-82` 逐端点 `gateOf()` 断言 | 每个内容端点的具体权限码（如 `GetNav` → `app:nav:read`） | 新增内容端点加 1 行 |
| `:84-91` fail-closed 循环 | 遍历 `CONTENT` 断言 `requiredApiPermission()` 非 `null` | 随 `CONTENT` 自动覆盖 |
| `:94-235` 4 组 `describe` | `/api/app/*` 每个端点一组 4 条（integration / 尾斜杠 308 / 权限码 / 无 deprecation 头） | 路线 B 新增端点补一组 |

`tests/unit/components/api-explorer-catalog.test.ts` 的 7 处清单与 4 处标题数字详表见 `references/endpoint-contract.md`「测试硬编码详表」。两份测试都只写不跑，门禁由用户手动触发。

## 请求参数与响应形状

| 真源 | 位置 | 对应目录字段 |
|---|---|---|
| `src/server/api/credential-bearer.ts` | `:82-86` `Authorization: Bearer <mflc_…>` 解析 | 派生 `Authorization` 头，`auth=login-credential/self` 必填 |
| `src/server/rbac/guard.ts` | `:91` `requireAppVersion()`、`:108` 读 `app-version`、`:115` 返回 426 | 内容端点 `app-version` 条件必填（地板 > 0 且客户端低于地板） |
| `src/pages/api/app/version.ts` | `:110-114` 读 `app-version` 计算 `force`；`:129` `export const HEAD = GET` | app/version 的 `app-version` 可选、缺头仍 200；`headAlias: true` |
| `src/server/tcm/envelope.ts` | `:11-12` `appEnvelope()` | `envelope: "legacy"` 的 `{code: 200, data, msg}` 形状 |
| `src/server/http.ts` | `:26-33` `readStringField()` | body 参数名大小写不敏感 |
| `src/server/app/email-register/form.ts` | 注册表单取参 | `params` 的 body 字段 |
| `src/server/app/bind-email/guard.ts` | 绑定邮箱取参 | `params` 的 body 字段 |
| `src/server/tcm/app-auth.ts` | `:122-134` 登录 / 验证码取参 | login 的 body 字段、`loginPayload()` 票据字段 |
| `src/server/tcm/app-account-binding.ts` | 账号绑定取参 | Bindings / HasPassword / QqBound 等响应字段 |
| `src/server/tcm/app-third-party.ts` | `:362-367` 第三方登录取参 | thirdPartyLogin 的 body 字段 |
| `src/server/rbac/resolve.ts` | 权限解析 | search-permission / mingci-permission 的响应字段 |
| `src/pages/api/AppBookRequest/*.ts` | 各 handler | `sourceFile`、`method`、query 取参 `searchParams.get()`、缺参 400 的 `error: "..."` 文本 |

`PARAM_SOURCE_FILES`（test.ts:52-60）把上面 7 个 helper 文件的文本拼进测试，供 body 字段名核对。新参数取自未登记的文件时须加进这张表。

## 端点注册检查

| 检查 | 位置 | 触发条件 |
|---|---|---|
| `ENDPOINT-004` | `scripts/check-endpoint-registration.ts:152` | handler 未登记进 `APP_BOOK_REQUEST_ROUTES`，大小写无法规范化 |
| `ENDPOINT-005` | `:160` | 已登记但既非内容路由也非匿名路由 |
| `ENDPOINT-006` | `:175` | 登记表中的路由在磁盘上没有 handler 文件 |
| `ENDPOINT-001` / `ENDPOINT-003` | `:125` / `:111` | handler 形态无法映射为单一路由 / catch-all 形态不识别 |
| `tests/unit/api-permissions.test.ts` | 见上方「测试同步」节 | 权限码分发与端点守卫一致性 |

这些脚本由门禁调用，**普通任务不自行运行**；新增端点后由用户手动触发 `.microfeed-gate-subset`。

## 权限码三镜像（仅新增权限码时）

`src/shared/Constants.ts` 的 `PERMISSION_CODES` + `src/server/rbac/seed.ts` + `migrations/00xx_*_permissions.sql`，三处同批改动，migration 注释需引用 `docs/novel-cms/adr/ADR-NNNN-*.md`（`scripts/check-adr.ts` 会扫 `ADR-NNNN`）。加**页面**必做 `src/server/rbac/AdminPageGuards.ts` 登记；新增端点不需要。

## i18n 与分层核对

- `src/shared/i18n/en.ts` 是 `TranslationKey` 真源，`zh-CN.ts` 是镜像；`api.explorer` 是字符串键，新增子文案挂在 `api.explorerDetail.*`。当前双语各 **45** 个叶子键、组件 **45** 处字面量 `t()`。
- 测试用 `src/shared/i18n/index.ts` 的 `flatten()` 做完整路径比对（test.ts:445-470），禁止手写 TS 源码解析、禁止动态 `t()` key。
- 分层铁律：`src/shared/ApiExplorerCatalog.ts` 只引 `./Constants`，不引 client 组件类型 / React / i18n runtime；`ApiExplorerApp.tsx` 在 client 层把 `ApiExplorerGroupView[]` 组装为 `AdminTreeGroup[]`；client 不 import server。
- OpenAPI 规范真源是 `src/shared/OpenApiDocument.ts` 与 `ApiSchemas.ts`；这两组 App 端点不进 `OPENAPI_DOCUMENT`，生成产物绝不手改。

## 测试里的真源读取方式

`tests/unit/components/api-explorer-catalog.test.ts` 用 `readFileSync(path.join(repositoryRoot, ...))` 直接读真源文本做断言（`:39` 求仓库根、`:61-63` 拼 helper 文本、`:71-73` 读网关真源、`:96-98` 读 `sourceFile`）。新增条目后所有 `readFileSync` 目标必须存在；测试只写不跑。
