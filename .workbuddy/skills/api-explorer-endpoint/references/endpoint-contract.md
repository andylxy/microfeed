# 目录条目字段契约

真源：`src/shared/ApiExplorerCatalog.ts`（2026-11-15 实测，29 个端点）。本文件给出每个字段的取值约束、对应测试断言，以及 helper 固定值、测试硬编码详表、派生函数的**唯一详表位置**；新增条目时逐项比对。文中行号是 2026-11-15 实测值，会随编辑漂移，以符号名为准。

## `ApiExplorerEndpoint` 字段表

| 字段 | 类型 | 约束 | 测试断言 |
|---|---|---|---|
| `id` | `string` | 唯一。`appbook-<route 小写>` 或 `app-<route>` | :115-120 唯一性 |
| `method` | `"GET" \| "POST"` | 与 `sourceFile` 导出的 `export const GET/POST` 一致，且另一个方法不出现 | :137-144 |
| `path` | `string` | 前缀 `/api/AppBookRequest/` 或 `/api/app/`；`appBookPath()` / 字面量 | :125 |
| `summary` | `string` | 非空中文说明 | :126 |
| `sourceFile` | `string` | `src/pages/api/` 前缀且文件真实存在，测试直接 `readFileSync` | :129、:213 |
| `categoryId` | 5 值之一 | `navigation / content / account / version / permission`；顺序由 `API_EXPLORER_CATEGORY_IDS` 固定 | :133、:498-508 |
| `auth` | 3 值之一 | `login-credential`（网关凭证门）/ `public`（网关匿名，handler 不自验）/ `self`（网关匿名，handler 内 `requireAppUser` 自验 `mflc_` 令牌） | :132、:188-202 |
| `permissionCode?` | `PermissionCode \| readonly PermissionCode[]` | 仅 `auth === "login-credential"` 有值；数组 = 双码任一门；每个码 ∈ `PERMISSION_CODES` | :221、:230、:237 |
| `envelope` | `"legacy" \| "plain"` | `legacy` = `{code, data, msg}` 三字段形状（当前在用）；`plain` = 纯 JSON；与路径命名空间一致 | :153-164 |
| `params?` | `ApiExplorerParam[]` | 只写端点特有参数；通用头由 `apiExplorerParameters()` 派生 | :246-325 |
| `responseExample` | `Record<string, unknown>` | 结构化对象，29 个端点全部有值；禁止 JSON 字符串 | :122、:339-350 |
| `errorExample?` | `Record<string, unknown>` | 仅 3 个内容 GET；对象恰 1 键 `error`，文本与源文件 400 的 `error: "..."` 一致 | :384-399 |
| `exampleNote?` | `string` | 错误响应、条件必填、二选一等补充说明 | — |
| `headAlias?` | `boolean` | 源文件存在 `export const HEAD = GET` 时才为 `true`（当前 app/version、app/announcements） | :146-152 |

## `ApiExplorerParam`

```ts
interface ApiExplorerParam {
  in: "query" | "body" | "header";
  name: string;
  required: "yes" | "no" | "conditional";
  example: string;
  note: string;
}
```

统一用 `param(location, name, required, example, note)` 构造（catalog.ts:103）。参数名必须能在真源里核到：

- `in: "query"` → 源文件出现 `searchParams.get("<name>")`（test.ts:246-263）
- `in: "body"` → 源文件或 `PARAM_SOURCE_FILES` 中某个 helper 出现 `readStringField(... "<name>"`（:265-278）
- `in: "header"` → 端点特有头在真源文件里可核（:279-288）；通用头不写进 `params`

`required: "conditional"` 用于条件必填与二选一，条件写在 `exampleNote`。

## 4 个条目 helper 的完整签名

```ts
interface EndpointOptions {
  headAlias?: boolean;
  params?: ApiExplorerParam[];
  responseExample?: ApiExplorerResponseExample;
  errorExample?: ApiExplorerResponseExample;
  exampleNote?: string;
}

function contentEndpoint(route: string, summary: string,
  permissionCode: PermissionCode, options?: EndpointOptions): ApiExplorerEndpoint;

function anonymousEndpoint(route: string, method: "GET" | "POST",
  summary: string, categoryId: ApiExplorerCategoryId,
  options?: EndpointOptions): ApiExplorerEndpoint;

function selfEndpoint(route: string, method: "GET" | "POST",
  summary: string, options?: EndpointOptions): ApiExplorerEndpoint;

function appEndpoint(route: string, summary: string,
  categoryId: ApiExplorerCategoryId,
  permissionCode: PermissionCode | readonly PermissionCode[],
  options?: EndpointOptions): ApiExplorerEndpoint;
```

固定值速查：

| helper | auth | categoryId | envelope | method | id | 默认 responseExample |
|---|---|---|---|---|---|---|
| `contentEndpoint` | `login-credential` | `content` | `legacy` | `GET` | `appbook-<小写>` | `emptyLegacy()` |
| `anonymousEndpoint` | `public` | 参数指定 | `legacy` | 参数指定 | `appbook-<小写>` | `emptyLegacy()` |
| `selfEndpoint` | `self` | `account` | `legacy` | 参数指定 | `appbook-<小写>` | `emptyLegacy()` |
| `appEndpoint` | `login-credential` | 参数指定 | `plain` | `GET` | `app-<route>` | `{}` |

`contentEndpoint` 固定 `categoryId: "content"`，因此 `auth=login-credential` 且分类不是 content 的 **AppBookRequest** 端点须写直接对象字面量，当前只有 navigation **2** 条（catalog.ts:232-255）。同一 `// navigation 3` 分组里的第 3 条 `getAboutInfo` 是 `anonymousEndpoint`（`auth=public`，catalog.ts:256）。`/api/app/*` 的 version / permission 分类虽然同为 `login-credential`，4 条全部用 `appEndpoint`（catalog.ts:423-453），不走直接对象。

## 响应示例构造函数

```ts
function legacyEnvelope(data: unknown): ApiExplorerResponseExample {
  return {code: 200, data, msg: "请求成功"};
}
function emptyLegacy(): ApiExplorerResponseExample;      // legacyEnvelope({})
function loginPayload(): ApiExplorerResponseExample;     // legacyEnvelope(登录票据对象)
```

`legacy` 示例必须恰为 `code / data / msg` 三键且 `code === 200`、`msg === "请求成功"`（test.ts:339-350）。`data` 为对象或数组表示成功，为字符串表示失败文案。具名 `data` 字段须在源文件或 helper 里可核（:365-382，当前 5 个 id 登记在 `named` 表里）。

`plain` 示例不得含 `code`；字段清单登记在 `PLAIN_RESPONSE_FIELDS`（test.ts:76-84），逐字段与源文件返回对象核对（:353-363）。

## 派生函数（新增条目后自动生效，禁止手写）

| 函数 | 位置 | 作用 |
|---|---|---|
| `apiExplorerPermissionCodes()` | :457 | 单码 / 双码归一化为数组 |
| `defaultApiExplorerEndpoint()` | :464 | 取数组首项为详情默认选中，空目录直接抛错 |
| `hasApiExplorerVersionGate()` | :475 | `auth === "login-credential" && path.startsWith("/api/AppBookRequest/")` |
| `apiExplorerParameters()` | :486 | 端点特有参数 + 派生 `Authorization` / `Content-Type` / `app-version` |
| `buildApiExplorerCurl()` | :512 | 由参数表拼 query / header / body 三段，行尾 ` \` 续行 |
| `buildApiExplorerGroups()` | :538 | 按 `API_EXPLORER_CATEGORY_IDS` 顺序过滤，产出中立 `ApiExplorerGroupView[]` |

`hasApiExplorerVersionGate()` 的判据是 `auth === "login-credential" && path.startsWith("/api/AppBookRequest/")`，新增内容端点自动命中；`/api/app/*` 的 version / permission 端点不受此门约束。

## 测试硬编码详表

`tests/unit/components/api-explorer-catalog.test.ts` 当前 **29 个 `it()`**，端点总数断言（`:115-120`）从真源数组长度派生，不用改。下表 **7 处清单 + 4 处标题数字**按新端点特征逐项检查；行号为 2026-11-15 实测值，以符号名为准。

| # | 名称 | 当前位置 | 需要改的条件 |
|---|---|---|---|
| 1 | `APP_ENDPOINT_ROUTES` | :44 | 路线 B 增删端点 |
| 2 | `PARAM_SOURCE_FILES` | :52 | 新参数取自未登记的 helper 文件 |
| 3 | `PLAIN_RESPONSE_FIELDS` | :76 | 路线 B 增删端点 |
| 4 | 带 `query` 的 id 列表 | :249-253 | 新端点带 query 参数（当前 3 个 id） |
| 5 | 无额外参数的 id 列表 | :330-334 | 新端点 `apiExplorerParameters()` 长度为 0（当前 3 个 public GET） |
| 6 | 具名 `data` 表 `named` | :366-372 | 新端点 `responseExample.data` 是具名对象（当前 5 个 id） |
| 7 | 有 `errorExample` 的 id 列表 | :386-390 | 新端点有缺参 400 错误示例（当前 3 个内容 GET） |
| 8 | 标题「29 个响应示例」 | :339 | 端点总数变化 |
| 9 | 标题「4 个 plain」 | :353 | 路线 B 数量变化 |
| 10 | 标题「仅 3 个内容 GET」 | :384 | `errorExample` 数量变化 |
| 11 | 标题「29 段待复制文本」 | :513 | 端点总数变化 |

另一份必查文件 `tests/unit/api-permissions.test.ts`（`CONTENT` / `ANONYMOUS` 两张清单、逐端点权限码断言、fail-closed 循环）的落点与条件见 `references/source-of-truth.md`「测试同步」。

## 真实条目摘录

带 query 与错误响应的内容端点（catalog.ts:259-265）：

```ts
contentEndpoint("GetBookChapter", "指定书籍的卷章目录（按会员档位过滤）", PERMISSION_CODES.APP_CHAPTER_READ, {
  errorExample: {error: "missing bookId"},
  exampleNote: "缺参返回纯 JSON 400 {\"error\":\"missing bookId\"}；bookId 含 / ? # : 等字符返回 400 {\"error\":\"invalid bookId\"}。错误响应不使用三字段信封。",
  params: [
    param("query", "bookId", "yes", "<bookId>", "书籍 ID（`GetBookChapter.ts:24`）；缺失或含非法字符返回 400"),
  ],
}),
```

匿名 POST 端点带 body 参数（catalog.ts:289-298）：

```ts
anonymousEndpoint("login", "POST", "账号密码登录，换取 mflc_ 登录凭证", "account", {
  exampleNote: "verificationCode 与 uuid 在登录管理打开图形验证码（captchaEnabled）时必填；uuid 取 getPicCaptcha 响应的 ValidCodeReqNo。字段名大小写不敏感（readStringField，http.ts:26-33）。",
  params: [
    param("body", "username", "yes", "<account>", "账号（`app-auth.ts:122`）；Android 侧常见写法 userName"),
    param("body", "password", "yes", "<password>", "口令（`app-auth.ts:123`）；Android 侧常见写法 passWord"),
    param("body", "verificationCode", "conditional", "<captcha_code>", "图形验证码（`app-auth.ts:133`）；captchaEnabled 时必填"),
    param("body", "uuid", "conditional", "<ValidCodeReqNo>", "验证码请求号（`app-auth.ts:134`）；取 getPicCaptcha 响应字段"),
  ],
  responseExample: loginPayload(),
}),
```

直接对象字面量（catalog.ts:244-255，navigation 分类）：

```ts
{
  auth: "login-credential",
  categoryId: "navigation",
  envelope: "legacy",
  id: "appbook-gettipsstyleconfig",
  method: "GET",
  path: appBookPath("GetTipsStyleConfig"),
  permissionCode: PERMISSION_CODES.APP_STYLE_READ,
  responseExample: legacyEnvelope({styles: {}, version: 0}),
  sourceFile: appBookSource("GetTipsStyleConfig"),
  summary: "提示语与阅读样式配置字典",
},
```
