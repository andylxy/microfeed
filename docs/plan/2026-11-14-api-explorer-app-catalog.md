# 功能立项规划：API Explorer 接入 App 相关功能 API 目录

- **状态**：已完成（6 步实施 + 2 次双轴审查 + 7 轮探针复验均已闭环；门禁待用户手动触发）
- **日期**：2026-11-14

## 背景

`/admin/api/explorer/` 页面原本展示公开 API v1 参考，随 ADR-0075 / ADR-0076 退役后，页面只剩占位文案（"公开 API 参考已下线，当前没有可浏览的端点"）。本功能把**现有 App 相关功能 API** 接入该页面，用分组树控件（`AdminGroupTree`）做左栏导航、右栏做端点详情，恢复可用内容。

App 相关 API 真源 = `src/pages/api/AppBookRequest/`（25 个端点，legacy `{code,data,msg}` 信封）与 `src/pages/api/app/`（4 个端点，App 内部通道，纯 JSON）。**两者均未登记进 `src/shared/OpenApiDocument.ts` 的 `OPENAPI_DOCUMENT`**：`src/pages/api/app/version.ts` 文件头明确写出「不注册进 OpenAPI 契约」，`AppBookRequest/*` 同样只走 App 内部通道。因此本功能用独立静态目录（SSOT）承载展示元数据，不复用 OpenAPI 生成产物。

## 落点

- 层级：
  - `src/shared/ApiExplorerCatalog.ts` —— 静态目录数据（纯数据，中立层，client 可 import，不引任何 server-only 依赖）。
  - `src/components/admin/api/ApiExplorerApp.tsx` —— React 岛（client 层）。
  - `src/pages/[adminPath]/api/explorer/index.astro` —— 挂载岛、保留既有 `SYSTEM_API_MANAGE` 守卫。
  - `src/shared/i18n/zh-CN.ts` + `en.ts` —— 新增分类与面板标签键。
  - `tests/unit/components/api-explorer-catalog.test.ts` —— 目录自检（写出不跑）。
- 分层约束：目录是纯展示元数据，放 `src/shared`（中立、client/server 均可 import）符合 AGENTS.md §3；UI 交互在 `src/components/admin`（client 层）；Astro 页只负责装配与守卫，符合"server 不 import client、React 不 import server"。
- 是否新增模块：否。本功能是给**既有页面**填充内容，不新增后台页面、不新增权限码、不新增 API 端点、不加迁移、不写 ADR（无架构决策，纯展示增强）。
- 加页面必做 `AdminPageGuards.ts` 登记：否（页面已存在，守卫码 `SYSTEM_API_MANAGE` 保持不变）。

## 范围边界（实施边界前置明确）

- **纳入**：`/api/AppBookRequest/*`（25）+ `/api/app/*`（4）= **29 个端点**，覆盖 5 个分类。
- **排除**：
  - `/api/auth/*`、`/api/oauth/*`（平台/鉴权通道，非"App 功能 API"）。
  - 已退役的公开 API v1（不再复活）。
  - **不做**"试一试 / 在线调用"执行器——本功能只做静态参考展示（这些端点需要登录凭证、`X-Device-Id`、版本头，不适合在后台直接发请求）。
  - 不改动 OpenAPI 生成链路、不加迁移、不改权限码、不动 `ADMIN_API_PAGES`（explorer 子页不变）。
- 是否允许新增文件：是，仅上述 3 个新文件 + 2 个 i18n 文件追加键。无文档同步项（无架构变更，无需改 ADR / 规则册）。

## 目录数据契约（`src/shared/ApiExplorerCatalog.ts`）

导出类型与常量：

- `ApiExplorerCategoryId = "navigation" | "content" | "account" | "version" | "permission"`
- `ApiExplorerAuth = "login-credential" | "public" | "self"` —— **三类，见下方"鉴权形态量化"**。
  - `login-credential`：网关层 `decideLoginCredentialApiRequest` 验 `mflc_` 登录凭证 + `api-permissions.ts` 逐端点 RBAC 门。
  - `public`：网关层 `isIntegrationApiPath` 返回 false → `return next()` 匿名放行（pre-auth / 配置字典），真正无需凭证。
  - `self`：网关匿名放行，但 handler 内部用 `requireAppUser` 自验 `mflc_` 令牌（已登录态）。**不是**网关 RBAC 码。
- `ApiExplorerParam` 接口：`{name: string; in: "query"; note: string}` —— 描述必填 query 参数（缺则 400 / 无法定位数据）。实测 4 条记录全部为 query，类型不预留 0 条数据的 `header` 分支，也不保留恒真的 `required: true` 字段。
- `ApiExplorerEndpoint` 接口字段：
  - `id: string` —— 稳定 slug（如 `appbook-getnav`），全局唯一。
  - `method: "GET" | "POST"` —— 取自各路由文件 `export const GET/POST`。`HEAD` 别名不单列，记 `headAlias` 标记。
  - `path: string` —— 真实 URL 路径，由文件位置推导（如 `/api/AppBookRequest/GetNav`、`/api/app/version`）。
  - `categoryId: ApiExplorerCategoryId`
  - `summary: string` —— 端点功能说明（中文，管理后台内部参考文案，直接写在目录里便于审阅，不走 29 条 i18n 键）。
  - `auth: ApiExplorerAuth`
  - `permissionCode?: PermissionCode | readonly PermissionCode[]` —— 类型取自 `src/shared/Constants.ts:399-401` 的 `PermissionCode`（`PERMISSION_CODES` 全部值的字面量联合），目录不再用裸 `string`；仅 `auth === "login-credential"` 时有值（`api-permissions.ts` 真源）；`self`/`public` 一律省略（网关层无 RBAC 码）。**双码任一门**用数组（如 `["app:search:global","app:search:book"]`）。
  - `envelope: "legacy" | "plain"` —— `AppBookRequest/*` = `legacy`（旧 `{code,data,msg}`，`appEnvelope` 包裹），`app/*` = `plain`。**29 端点中 25 用 legacy、4 用 plain，已逐项核实 `app/*` 不引 `appEnvelope`**。
  - `requiredParams?: ApiExplorerParam[]` —— 必填参数完整性字段；实测 29 端点中仅 3 个内容 GET 有必填 query 参数（GetBookChapter 的 `bookId`、GetChapterContent 的 `chapterId`|`signatureId`、GetBookIdFang 的 `bookId`），其余 26 个无必填参数。
  - `headAlias?: boolean` —— 仅 `app/version`、`app/announcements` 为 `true`（两文件 `export const HEAD = GET`）；其余 27 个省略（`false`）。
  - `sourceFile: string` —— 对应路由源文件相对路径（`src/pages/api/AppBookRequest/GetNav.ts`），用于可追溯与测试断言。
- `API_EXPLORER_ENDPOINTS: readonly ApiExplorerEndpoint[]` —— 29 条，作为唯一真源。
- `API_EXPLORER_CATEGORY_IDS` —— 5 个分类键，`as const satisfies readonly ApiExplorerCategoryId[]`，决定左栏顺序且首项类型确定。
- `APP_BOOK_REQUEST_PATH_PREFIX = "/api/AppBookRequest/"` —— 目录内拼路径、组件内判版本门共用，避免裸串散落。
- `apiExplorerPermissionCodes(endpoint): PermissionCode[]` —— 单码 / 双码任一归一化，详情面板与目录自检共用，避免两处重复实现。
- `defaultApiExplorerEndpoint(): ApiExplorerEndpoint` —— 目录恒非空的默认选中项，空目录直接抛错（fast-fail）。
- `ApiExplorerGroupView {key; endpoints}`（中立）与 `buildApiExplorerGroups(): ApiExplorerGroupView[]` —— 只按 `API_EXPLORER_CATEGORY_IDS` 顺序分组，**不含** `labelKey`、不引 i18n / React / client 类型。分类名与 `AdminTreeGroup[]` 的组装在 `ApiExplorerApp.tsx` 用字面量 `t()` 完成。

### 分类与端点映射（29 条，已逐项对照真源：`access.ts` / `api-permissions.ts` / `middleware.ts` / 各路由文件）

> 列含义：method(+HEAD) · path · auth(三类) · 权限码(仅 login-credential 有) · 必填参数 · 信封。
> 计数校验：navigation 3 + content 6 + account 16 + version 2 + permission 2 = **29**。

**navigation 导航与界面配置（3）**
- GET `/api/AppBookRequest/GetNav` · `login-credential` · `app:nav:read` · 无必填 · legacy
- GET `/api/AppBookRequest/GetTipsStyleConfig` · `login-credential` · `app:style:read` · 无必填 · legacy
- GET `/api/AppBookRequest/getAboutInfo` · `public` · 无 · 无必填 · legacy

**content 内容数据（6，全部 login-credential + 版本门；版本门另含 navigation 2 个，合计 8）**
- GET `/api/AppBookRequest/GetBookChapter` · `login-credential` · `app:chapter:read` · 必填 `bookId`(query,缺则 400) · legacy
- GET `/api/AppBookRequest/GetChapterContent` · `login-credential` · `app:content:read` · 必填 `chapterId` 或 `signatureId`(query,任一,缺则 400) · legacy
- GET `/api/AppBookRequest/GetBookIdFang` · `login-credential` · `app:fang:read` · 必填 `bookId`(query,缺则 400) · legacy
- GET `/api/AppBookRequest/GetAllZhongYao` · `login-credential` · `app:zhongyao:read` · 无必填 · legacy
- GET `/api/AppBookRequest/GetAliaZhongYao` · `login-credential` · `app:zhongyao:read` · 无必填 · legacy
- GET `/api/AppBookRequest/GetAllMingCi` · `login-credential` · `app:mingci:view` · 无必填 · legacy

**account 账号与登录（16 = 11 public + 5 self）**
- public（11）：POST `login`、POST `thirdPartyLogin`、GET `getPicCaptcha`、GET `getLoginMethods`、POST `emailCodeGet`、POST `emailCodeCheckout`、POST `emailRegister`、POST `checkEmailRegistered`、POST `emailPwdResetSend`、POST `emailPwdResetCheckout`、POST `emailPwdResetCommit` — 均无权限码、无必填 query（各端点内部按需读 body 字段）、legacy 信封。
- self（5，handler 内 `requireAppUser` 验 `mflc_`）：GET `getAccountBindings`、POST `bindAccount`、POST `bindEmailSend`、POST `bindEmailCommit`、POST `unbindAccount` — 均无网关权限码、legacy 信封（bind* 经 `appEnvelope`/`bindingEnvelope` 包裹）。

**version 版本与公告（2，login-credential，非版本门，HEAD=GET）**
- GET `/api/app/version` · `login-credential` · `app:version:read` · 无必填参数（`app-version` 头可选，缺失不返回 426）· plain · `headAlias:true`
- GET `/api/app/announcements` · `login-credential` · `app:announcement:read` · 无必填 · plain · `headAlias:true`

**permission 权限查询（2，login-credential，plain）**
- GET `/api/app/search-permission` · `login-credential` · `["app:search:global","app:search:book"]`（双码任一）· 无必填 · plain
- GET `/api/app/mingci-permission` · `login-credential` · `app:mingci:view` · 无必填 · plain

### 鉴权形态量化（三类，非两类）
- `login-credential` = **12**：navigation 2 + content 6 + version 2 + permission 2。
- `public` = **12**：navigation 1(getAboutInfo) + account 11。
- `self` = **5**：account 5(bind* + getAccountBindings)。
- 校验：12 + 12 + 5 = 29，与文件数一致。
- 真源：`isIntegrationApiPath`（content 8 + app/* 4 = 12 命中 → 走凭证门）；`APP_BOOK_REQUEST_ANONYMOUS_ROUTES`（17，网关匿名）再拆 12 public + 5 self（self 端点 handler 内 `requireAppUser`）。

### 权限码维度量化
- 有网关权限码的端点 = **12**（全部是 `login-credential` 那 12 个）。
- **无网关权限码的端点 = 17**（12 public + 5 self）：public 真无门；self 用 `requireAppUser`（不是 `PERMISSION_CODES` 里的码）。
- 单码 11 个、双码任一门 1 个（search-permission）。
- 用到的不同权限码 = **11 个**：`app:nav:read`、`app:style:read`、`app:chapter:read`、`app:content:read`、`app:fang:read`、`app:zhongyao:read`(×2 端点)、`app:mingci:view`(×2 端点)、`app:search:global`、`app:search:book`、`app:version:read`、`app:announcement:read`——**全部已确认存在于 `src/shared/Constants.ts` 的 `PERMISSION_CODES`**（行 308–386）。

### 方法 / HEAD / 信封 / 版本门 / 配额 量化
- 方法：GET **16**（网关 integration 的 8 个 AppBookRequest + app/* 4 + 匿名 GET 4: getPicCaptcha/getAboutInfo/getLoginMethods/getAccountBindings）；POST **13**（account 13）。16 + 13 = 29。源文件全量导出实测 `export const GET` 16 / `POST` 13 / `HEAD` 2。
- HEAD 别名：**仅 2**（app/version、app/announcements，`export const HEAD = GET`）；其余 27 个无 HEAD。
- 信封：legacy `{code,data,msg}` **25**（全部 AppBookRequest）；plain JSON **4**（全部 app/*，已核实 `app/*` 不引 `appEnvelope`）。
- 版本门（requireAppVersion→426）：**仅 8** 个 `login-credential` 且路径以 `/api/AppBookRequest/` 开头的端点（navigation 2 + content 6）；app/* 4 + 匿名 AppBookRequest 17 = 21 不经过版本门。判据用 `auth + 前缀`，按「content 分类」判定会漏掉 GetNav / GetTipsStyleConfig。
- App 写配额消费（quotaSelect）：**仅 8** 个 integration AppBookRequest；app/* 与匿名 AppBookRequest 不计数（仍有 429 限流，但无配额 UPSERT）。

### 必填参数完整性
- 29 端点中仅 **3** 个内容 GET 有必填参数，合计 **4 条 query 记录**：GetBookChapter(`bookId`)、GetChapterContent(`chapterId` 或 `signatureId`)、GetBookIdFang(`bookId`)；余 **26** 个无必填参数。
- `app/version` 读取 `app-version` 请求头，但 `src/server/rbac/guard.ts:69-72` 明确版本门只作用于 `/api/AppBookRequest/*`；该头仅用于计算 `force`，缺失时按旧客户端处理并仍返回 200，**不触发 426、不算必填参数**。目录不为其登记 `requiredParams`。
- `requiredParams` 是可选字段（`ApiExplorerParam[]`），实测 4 条记录全部为 `in:"query"`。类型只保留当前实际存在的 query 形态：`in:"header"` 分支与恒真的 `required:true` 在第 2 次复审后删除，避免为 0 条数据维护类型、文案与渲染分支。

### 数据异常登记册（Anomaly Register，必须逐项在目录与 UI 中显式处理，不得模糊）
1. **self 自鉴分裂（5 端点）**：17 个"网关匿名"端点并非同质——12 真公开、5 由 handler `requireAppUser` 自鉴。目录 `auth` 必须用第三值 `self`，UI 详情需明示"需已登录 `mflc_` 令牌，非后台 RBAC 码"，否则会把需登录的绑定端点误标为"公开"。
2. **双码任一（1 端点）**：search-permission 的 `permissionCode` 是 `["app:search:global","app:search:book"]`，`permissionCode` 字段类型必须是 `PermissionCode | readonly PermissionCode[]`，UI 渲染"持任一即可"。
3. **17/29 无网关权限码**：`public` 与 `self` 均不挂 `PERMISSION_CODES` 码；UI 不能显示空权限码就当"无需鉴权"——`self` 仍需登录。
4. **HEAD 别名（2）**：version/announcements 暴露 `HEAD=GET`；目录 `method` 记 GET，`headAlias:true`，UI 可选标注"支持 HEAD"，不单列端点。
5. **必填参数缺口（3 GET / 4 条 query / 0 header）**：仅 method+path 会漏掉 GetBookChapter/GetChapterContent/GetBookIdFang 的必填 query；`requiredParams` 补齐。`app-version` 头可选，不在此列。
6. **信封不一致**：25 legacy + 4 plain 混存，UI 详情必须按 `envelope` 字段区分展示信封结构，不能统一假设。
7. **版本门范围**：8 内容端点可能返回 426（强制升级），UI 详情需标注"低版本客户端可能被版本门拦截"，与其余 21 个区分。

## i18n 新增键（`src/shared/i18n/zh-CN.ts` 与 `en.ts` 的 `api` 命名空间下）

- **命名空间约束**：`api.explorer` 在两文件中是**字符串**（"API Explorer" / "API 浏览器"），供 `AdminApiNavigation.ts` 的 `nameKey` 用，同一键不能再挂子键。因此全部面板键挂在新增对象 **`api.explorerDetail.*`** 下，`api.explorer` 保持不动。
- 分类名 5 个：`explorerDetail.categories.{navigation,content,account,version,permission}`。
- 鉴权三值：`explorerDetail.authKinds.{loginCredential,public,self}`（`self` 明示「需已登录 `mflc_` 令牌，非后台 RBAC 码」）。字段名标签另用 `explorerDetail.auth`，避免同一键既是字符串又是对象。
- 参数位置：`explorerDetail.param.query`（仅此 1 个；`param.header` 随 0 条数据的 header 分支删除）。
- 面板标签 18 个：`treeRoot` / `method` / `path` / `auth` / `permission` / `permissionAnyOf` / `permissionNone` / `permissionSelf` / `envelope` / `envelopeLegacy` / `envelopePlain` / `requiredParams` / `requiredParamsNone` / `sourceFile` / `summary` / `headAlias` / `versionGate` / `notes`（合计 **27 个叶子键**，含上面 5+3+1）。
  - `permissionNone` 与 `permissionSelf` 分开：17 个无码端点中 12 个 `public` 显示「网关匿名放行」，5 个 `self` 显示「由端点自行校验令牌」，避免「无码＝无需鉴权」的误读。
  - `notes` 承载 HEAD 别名与版本门附注，两者不再误挂到 `method` 行。
  - `title` / `description` / `endpointCount` 三个键在实现中未使用；`empty` / `selectHint` 因空态不可达（默认选中首端点且无清空路径）成为死键；`param.header` 服务 0 条数据。第 2 次复审后 6 个死键连同不可达空态分支一并删除。
- 组件所有 `t()` 调用都用**字符串字面量**：`scripts/check-i18n.ts` 只扫字面量，动态拼 key 会绕过检查并在漏键时静默显示原始 key。
- 端点摘要 `summary` **不**进 i18n（直接写在目录里，避免 29×2 条键）。
- 旧键 `api.explorerPlaceholder`：两文件与页面引用一并删除，全仓 0 引用。

## React 岛（`src/components/admin/api/ApiExplorerApp.tsx`）

- 复用既有布局壳 `AdminTreeNavLayout`（左 `<nav>` 固定宽 + 右主区），左栏内嵌 `AdminGroupTree`，右栏为 `AdminSectionCard` 详情。
- 受控状态（与 `AdminGroupTree` 契约一致）：
  - `expandedKeys: readonly string[]` —— 默认展开首个分类；手风琴单展开（选中新分组时替换）。
  - `selected: ApiExplorerEndpoint` —— 默认取 `defaultApiExplorerEndpoint()` 的首个端点；分组树的 `selectedLeafId` 取 `selected.id`。第 2 次复审删除不可达空态后不再有 `null` 状态。
  - `onToggleGroup(key)` / `onSelectLeaf(id)` 回调；`onSelectLeaf` 在目录内按 id 查找，未命中直接抛错（fast-fail，无 fallback）。
- 左栏：`useMemo` 把 `buildApiExplorerGroups()` 的中立视图在 client 层映射成 `AdminTreeGroup[]`（`key` = categoryId、`label` = 字面量 `t()` 分类名、`count` = 端点数、leaf 的 `label` = path / `description` = summary）；`root={{label: treeRoot, count: 29}}` 走 `AdminGroupTree` 既有总览行，不自绘标题。
- 右栏详情卡用 `<dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">`（`docs/zh/07-frontend-and-styles.md:33` 硬规范），渲染选中端点：
  - 标题 = `summary`，副标题 = `path`。
  - 行：`method / path`、功能说明、鉴权（三值标签）、权限码（单码直接列；双码任一加 `permissionAnyOf`；无码按 `self` / `public` 分别显示 `permissionSelf` / `permissionNone`）、响应信封（legacy/plain）、必填参数（query 标签 + `note`，无则 `requiredParamsNone`）、源文件（等宽）。
  - `notes` 行：仅在 `headAlias` 或 `hasVersionGate()` 为真时渲染；`hasVersionGate` 判据 = `auth === "login-credential"` 且路径以 `APP_BOOK_REQUEST_PATH_PREFIX` 开头（8 个）。
  - 无空态分支：`selected` 恒非空，`empty` / `selectHint` 两键删除，避免不可达 UI 与死键。
- 不发起任何网络请求；目录静态 import。

## Astro 页改造（`src/pages/[adminPath]/api/explorer/index.astro`）

- 保留顶部 `requirePagePermission(... SYSTEM_API_MANAGE ...)` 守卫与 `AdminShell`（`activeNavItem=API`、`apiActivePage="explorer"`、`pageTitle`/`documentTitle` 不变）。
- 删除占位 `<div>…explorerPlaceholder…</div>`。
- 在 `AdminShell` 内挂载 `<ApiExplorerApp client:only="react">` 并配 `<AdminPageFallback slot="fallback" kind="list" />`（与 `ming-ci/index.astro` 同款挂载方式）。
- 移除已不用的 `explorerPlaceholder` 翻译调用。

## 测试（写出不跑）

新增 `tests/unit/components/api-explorer-catalog.test.ts`。第 2 次双轴复审判定原约 10 个纯计数断言属 `docs/zh/09-new-module.md:132` 禁止的「复述实现」——期望值改从真源推导，不在测试里复述目录自身的计数：

- 端点总数 = `APP_BOOK_REQUEST_ROUTES.length + APP_ENDPOINT_ROUTES.length`（4 条来自 `apiPathDetails()` 前置分支）；`id` 唯一性用 `new Set(...).size === endpoints.length`。
- 每条必填字段非空与取值枚举（`id`/`method`/`path`/`categoryId`/`summary`/`auth`/`envelope`/`sourceFile`）。
- `method` 与 `headAlias` 逐条读 `sourceFile` 核对 `export const GET/POST` 与 `export const HEAD = GET` 导出行；信封按路径命名空间逐条判定。
- **AppBookRequest 端点** route 集合 === `APP_BOOK_REQUEST_ROUTES`；`APP_BOOK_REQUEST_CONTENT_SUFFIXES` 的 8 条与 `APP_BOOK_REQUEST_ANONYMOUS_ROUTES` 的 17 条互斥且并集 === 该常量集合。
- `auth` 与网关 integration 划分逐条一致（integration 8 + app/* 4 = 12 走凭证门，其余必须落在匿名路由表里）。
- app/* 4 条 route === `APP_ENDPOINT_ROUTES` 且全为 `login-credential`。
- `auth === "login-credential"` ⟺ 存在 `permissionCode`（双向，不写硬编码 12/17）。
- 每个 `permissionCode` ∈ `PERMISSION_CODES`；`search-permission` 双码数组逐元素核对。
- 必填参数：只出现在 3 个内容端点，参数名逐项核对，且每个名字都能在对应源文件里找到 `searchParams.get("...")`；`app/version` 的 `requiredParams` 为 `undefined`。
- 每条 `sourceFile` 指向真实文件（`existsSync`）。
- `buildApiExplorerGroups()` 分组数、键顺序取自 `API_EXPLORER_CATEGORY_IDS`，覆盖全部端点 id，且中立视图不含 `labelKey`。
- 既有 `admin-api-foundation.test.ts` 不变（`ADMIN_API_PAGES` 子页清单未改）。

## 影响面

- 新增：`src/shared/ApiExplorerCatalog.ts`、`src/components/admin/api/ApiExplorerApp.tsx`、`tests/unit/components/api-explorer-catalog.test.ts`、本 plan、`docs/plan/featureList.md` 一行、`.scratch/api-explorer-app-catalog/`（spec + 6 张工单）、`.workbuddy/memory/2026-11-14.md` 两条记录。
- 修改：`src/pages/[adminPath]/api/explorer/index.astro`（替换占位、挂岛）、`src/shared/i18n/zh-CN.ts`、`src/shared/i18n/en.ts`（加键、删 `explorerPlaceholder`）。
- 不触碰：`AdminGroupTree.tsx`（复用，零改动）、`AdminTreeNavLayout.tsx`（复用）、`AdminApiNavigation.ts`（子页不变）、`AdminPageGuards.ts`、`Constants.ts` 权限码（仅引用类型与值）、`OpenApiDocument.ts`/`ApiSchemas.ts`（生成产物不碰）、任何迁移。
- API 规范真源不受影响；D1 查询：本功能纯前端展示 + 静态数据，无数据库访问。

## 上游隔离

- 无新逻辑落 `ext_*`；纯展示，无 server 写入。
- 架构决策：无（无 ADR）。

## 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行为凑证据运行 `yarn test` / `typecheck` / `check` / 构建 / dev server。
- 自验（只读探针 `.agent-tmp/api-explorer-probe.mjs`，跑完即删）：第 1 轮 27 项 / 25 PASS 2 FAIL（探针自身两处缺陷：叶子键前缀、把 import 当守卫调用）；修探针后第 2 轮 27 PASS 0 FAIL；第 1 次双轴审查后第 3 轮扩到 37 项、37 PASS 0 FAIL；删脚本前第 4 轮回归 37 PASS 0 FAIL；第 2 次双轴审查后重建探针，第 5 轮 46 项 / 44 PASS 2 FAIL（探针自身两处缺陷：`trim()` 吃掉状态行前导空格、注释里的 `AdminTreeGroup[]` 被误判为 import），修探针后第 6 轮 **46 项 / 46 PASS / 0 FAIL**，删除探针前第 7 轮回归同为 46 PASS 0 FAIL。`tsc` 类型检查与单测由用户手动触发的门禁覆盖。
- 手动验收（用户执行或门禁后）：访问 `/admin/api/explorer/`，确认左栏 5 个分类、共 29 个端点可展开；点击任一端点右栏显示方法/路径/鉴权/权限码/信封/源文件/摘要；窄屏下左右栏堆叠。

### 完成记录（绑真实证据）

**`git diff --stat`（第 2 次复审修复后重新采集，仅含已跟踪文件）**

```text
 docs/plan/featureList.md                       |  1 +
 src/pages/[adminPath]/api/explorer/index.astro | 11 ++++----
 src/shared/i18n/en.ts                          | 36 +++++++++++++++++++++++++-
 src/shared/i18n/zh-CN.ts                       | 36 +++++++++++++++++++++++++-
 4 files changed, 76 insertions(+), 8 deletions(-)
```

**未跟踪的新增文件（`git status --short`，4 个）**：`docs/plan/2026-11-14-api-explorer-app-catalog.md`、`src/shared/ApiExplorerCatalog.ts`、`src/components/admin/api/ApiExplorerApp.tsx`、`tests/unit/components/api-explorer-catalog.test.ts`。另 `?? .agent-tmp/` 是既有未跟踪目录（本任务探针已删，目录内其它任务文件保持不动）；`.scratch/api-explorer-app-catalog/`（spec + 6 工单）与 `.workbuddy/memory/2026-11-14.md` 按项目约定不入库。

**`git diff --check`**：exit 0（仅 2 条 LF→CRLF warning，非错误）。

**只读探针 `.agent-tmp/api-explorer-probe.mjs`（跑完即删）**：
- 第 1 轮 27 项 / 25 PASS / 2 FAIL：B1 叶子键多拼了 `explorerDetail.` 根名、B6 把 `requirePagePermission` 的 import 当成调用。两处均为探针自身缺陷，修探针后复跑。
- 第 2 轮 27 项 / 27 PASS / 0 FAIL。
- 第 1 次双轴审查后第 3 轮扩到 **37 项 / 37 PASS / 0 FAIL**：`en=30 zh=30`、`t()` 字面量 `calls=30 unresolved=0`、端点 29、auth 12/12/5、GET 16 / POST 13、信封 25/4、HEAD 2、25 route 集合与 `APP_BOOK_REQUEST_ROUTES` 一致、8+17 互斥并集 25、12 有码 / 11 个不同码、双码 1、必填参数 3/4/26、29 个 `sourceFile` 全存在、5 分组 3,6,16,2,2、版本门 8、`sourceFile` 缺失 0。
- 第 4 轮（删除探针前回归）37 项 / 37 PASS / 0 FAIL。
- 第 2 次双轴审查后重建探针，第 5 轮 46 项 / 44 PASS / 2 FAIL：异常 ③ `execSync(...).trim()` 吃掉 `git status --short` 首行前导空格（M 行 4 判成 3）；异常 ④ C18 把 `ApiExplorerCatalog.ts` 注释里的 `AdminTreeGroup[]` 当作 import 证据。两处均为探针自身缺陷，改为保留前导空格的行解析 + 只校验 `^import` 语句后复跑。
- 第 6 轮 **46 项 / 46 PASS / 0 FAIL**：`en=27 zh=27`、`t()` 字面量 `calls=27 unresolved=0`、死键 6 个全删、空态分支 0、`PermissionCode` 类型收窄、`ApiExplorerParam` 无 `required`/`header`、权限码归一化单一实现、逐源文件 `GET 16 / POST 13 / HEAD 2` 与目录一致、29 个 `sourceFile` 全存在、5 分组 3,6,16,2,2、版本门 8。
- 第 7 轮（删除探针前回归）46 项 / 46 PASS / 0 FAIL。

**`/code-review` 第 1 次双轴**：Standards 轴 1 硬违规（`<dl>` 自创 `ROW_CLASS`）+ 5 个 judgement call；Spec 轴 4 项缺失 + 2 项范围蔓延 + 0 项实现有误。需改代码的 finding 合并为 5 组修复动作（`.scratch/api-explorer-app-catalog/spec.md` 预检修正 8–12），全部落入第 3 轮修复循环并复验通过。该轮曾把「目录计数断言」裁定为「SSOT 对照、非复述实现」，**第 2 次复审推翻此裁定**。

**`/code-review` 第 2 次双轴**（基线 `HEAD 560519c` + 全部未提交改动，两轴并行只读）：Standards 轴 2 硬违规 + 3 判断项、Spec 轴 0 缺失 + 0 蔓延 + 1 实现有误（空态不可达死分支），合计 6 项 finding → 6 组修复（见下节）。

- 结果：6 步实施清单全部完成，`/admin/api/explorer/` 由占位文案改为 5 分类 / 29 端点的分组树目录；6 张工单全部 `done`；两轮审查 finding 全部闭环。
- 遗留：**门禁未跑**——`yarn test` / `typecheck` / `check` / 构建 / dev server 均未执行，待用户手动触发 `.microfeed-gate-subset`；无 commit / push / 建分支。

## 第 2 次双轴复审修复记录（2026-11-14，修复循环 4）

| # | 轴 / 级别 | finding | 修复 |
|---|---|---|---|
| 1 | Standards / 硬违规 | 测试头注释「锁死」、本 plan 完成记录「对齐」属明列黑话 | 改为「逐项核对」「集合与…一致」 |
| 2 | Standards / 硬违规 | 约 10 个纯计数断言复述实现（违反 `09-new-module.md:132`） | 期望值全改从 `APP_BOOK_REQUEST_ROUTES` / `APP_BOOK_REQUEST_CONTENT_SUFFIXES` / `apiPathDetails()` / `PERMISSION_CODES` / `API_EXPLORER_CATEGORY_IDS` / 路由源文件导出推导 |
| 3 | Standards / 判断项 | `permissionCodes()` 在组件与测试逐字重复 | 抽 `apiExplorerPermissionCodes()` 到 shared 层，两处共用 |
| 4 | Standards / 判断项 | `in:"header"` + `required:true` 服务 0 条数据 | `ApiExplorerParam` 收窄为 `{in:"query";name;note}`，删 `param.header` 双语键与 `labels.paramHeader` 分支；前置同步本 plan §目录数据契约 / §必填参数 / §i18n / §测试 / 实施清单与工单 02、03 |
| 5 | Standards / 判断项 | `permissionCode` 用裸 `string` 承载领域概念 | 收窄为 `PermissionCode \| readonly PermissionCode[]`（`Constants.ts:399-401`），前置同步本 plan §目录数据契约与异常登记册 2 |
| 6 | Spec / 实现有误 | 空态为不可达死分支，`empty`/`selectHint` 成死键 | 取「删除死分支」分支：`selected` 改为非 nullable 的端点对象、删空态三元与两个双语键；未新增交互，避免范围蔓延 |

两轴报告原样并列未合并；修复后重建只读探针复验 46 项全 PASS（第 5 轮 44/46 为探针自身缺陷，修探针后第 6 轮 46/46），`git diff --check` exit 0。

## 实施边界

- **改动范围**：仅上述 3 个新文件 + 2 个 i18n 文件追加键 + 1 个 astro 页改造；复用 `AdminGroupTree`/`AdminTreeNavLayout` 零改动。
- **排除范围**：`/api/auth/*`、`/api/oauth/*`、已退役 v1、**不做在线调用执行器**、不加页面/权限码/迁移/ADR、不碰 OpenAPI 生成产物与 `Constants.ts` 权限码定义（仅引用）。
- **是否允许新增文件**：是，仅 `src/shared/ApiExplorerCatalog.ts`、`src/components/admin/api/ApiExplorerApp.tsx`、`tests/unit/components/api-explorer-catalog.test.ts`。
- **新增文件落位**：目录数据落 `src/shared/`（中立层，client/server 可 import，不引 server-only）；UI 落 `src/components/admin/api/`；测试落 `tests/unit/components/`。
- **是否需要同步文档**：仅 `featureList.md` + 本 plan；无架构变更，无需改 ADR / 规则册 / AGENTS.md。

## 实施清单（原子化）

1. 新建 `src/shared/ApiExplorerCatalog.ts`：定义 `ApiExplorerCategoryId`(5) / `ApiExplorerAuth` / `ApiExplorerParam`(`in:"query"`) / `ApiExplorerEndpoint` / `ApiExplorerGroupView` 类型与 `API_EXPLORER_CATEGORY_IDS`(`as const`)、`APP_BOOK_REQUEST_PATH_PREFIX`、`API_EXPLORER_ENDPOINTS`（**29 条**）、`apiExplorerPermissionCodes()`、`defaultApiExplorerEndpoint()`、`buildApiExplorerGroups()`。`permissionCode` 用 `PermissionCode | readonly PermissionCode[]`；requiredParams 为 3 端点 / 4 条 query；headAlias 仅 2 处。
2. 在 `src/shared/i18n/zh-CN.ts` 与 `en.ts` 的 `api` 命名空间新增 `explorerDetail` 对象：5 个分类键 + 3 个 `authKinds` 键 + 1 个 `param.query` 键 + 18 个面板标签键（含 `permissionSelf`、`notes`），合计 27 个叶子键；删除 `title` / `description` / `endpointCount` / `empty` / `selectHint` / `param.header` 六个死键；删除 `api.explorerPlaceholder` 键及两文件引用；`api.explorer` 字符串保持不动。
3. 新建 `src/components/admin/api/ApiExplorerApp.tsx`：复用 `AdminTreeNavLayout` + `AdminGroupTree`（client 层把 `buildApiExplorerGroups()` 映射成 `AdminTreeGroup[]`，`root={{label, count: 29}}` 走既有总览行）+ `AdminSectionCard`；`<dl>` 用 `grid gap-x-6 gap-y-3 sm:grid-cols-2`；显式区分三类鉴权、单码/双码任一、无码的 self vs public、legacy vs plain、必填 query 参数、`notes` 行承载 HEAD 与版本门（8 个端点按 `auth + 前缀` 判定）；所有 `t()` 用字面量；`expandedKeys`/`selected` 受控，无空态分支；纯静态 import 目录，无网络请求。
4. 改造 `src/pages/[adminPath]/api/explorer/index.astro`：保留顶部 `requirePagePermission(... SYSTEM_API_MANAGE ...)` 守卫与 `AdminShell`；删除占位 `<div>…explorerPlaceholder…</div>`；挂载 `<ApiExplorerApp client:only="react">` + `<AdminPageFallback slot="fallback" kind="list" />`。
5. 新建 `tests/unit/components/api-explorer-catalog.test.ts`：按「测试（写出不跑）」节全部真源对照断言，不复述目录自身的计数。
6. 走 `/code-review` 双轴审查（2 次）+ 只读探针修复循环；回填 `docs/plan/featureList.md` 状态 ✅、本 plan 完成记录、spec 完成记录、6 张工单 `done`，同步方案中被预检修正推翻的描述。

状态：6 步已执行完毕，见上方「完成记录」与「第 2 次双轴复审修复记录」。
