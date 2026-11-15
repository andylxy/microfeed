# 目录条目模板片段

供人工 `Edit` 填入 `src/shared/ApiExplorerCatalog.ts` 的 `API_EXPLORER_ENDPOINTS` 数组。**这是参考文本，禁止用脚本自动插入**；项目红线禁止程序化改代码。占位符统一用单尖括号 `<placeholder>`，与 catalog 现有的 `<bookId>` / `<account>` 口径一致；逐个替换成真源核对过的实际值。插入位置按 `categoryId` 分组注释（`// navigation 3` / `// content 6` / `// account 16` / `// version` / `// permission`）归位，同时更新该分组注释里的数量。本文不维护行号表；行号会随编辑漂移，以符号名为准，位置见 `references/endpoint-contract.md`。

## 片段 1 · 内容端点（网关凭证门 + 三字段信封）

```ts
contentEndpoint("<Route>", "<中文摘要>", PERMISSION_CODES.<CODE>, {
  params: [
    param("query", "<name>", "yes", "<placeholder>", "<取参位置与缺参行为>"),
  ],
  responseExample: emptyLegacy(),
  errorExample: {error: "<源文件的 400 错误文本>"},
  exampleNote: "<条件必填 / 二选一 / 错误响应形状说明>",
}),
```

`errorExample` 与 `exampleNote` 只在端点确实返回纯 JSON 400 时填；填入后须同步测试里有 `errorExample` 的 id 列表与对应标题数字，位置见 `references/endpoint-contract.md`「测试硬编码详表」。

## 片段 2 · 匿名端点

```ts
anonymousEndpoint("<Route>", "GET", "<中文摘要>", "<categoryId>", {
  params: [
    param("body", "<name>", "yes", "<placeholder>", "<取参位置>"),
  ],
  responseExample: legacyEnvelope({<字段>: "<示例值>"}),
}),
```

`method` 取 `GET` / `POST`；`categoryId` 取 `navigation` / `account` / `version` / `permission` 之一。POST 端点会自动派生 `Content-Type: application/json` 头，不写进 `params`。

## 片段 3 · 自验令牌端点

```ts
selfEndpoint("<Route>", "POST", "<中文摘要>", {
  params: [
    param("body", "<name>", "conditional", "<placeholder>", "<触发条件>"),
  ],
  responseExample: emptyLegacy(),
}),
```

`auth` 固定 `self`、`categoryId` 固定 `account`。派生 `Authorization: Bearer <mflc_token>` 头，不写进 `params`。

## 片段 4 · `/api/app/*` 端点（纯 JSON）

```ts
appEndpoint("<route>", "<中文摘要>", "<categoryId>", PERMISSION_CODES.<CODE>, {
  headAlias: true,
  responseExample: {<字段>: "<示例值>"},
}),
```

`headAlias` 只在源文件写了 `export const HEAD = GET` 时填。`responseExample` 不得含 `code`；字段名同步登记进测试 `PLAIN_RESPONSE_FIELDS`。双码任一门把 `permissionCode` 换成数组 `[PERMISSION_CODES.A, PERMISSION_CODES.B]`。

## 片段 5 · 直接对象字面量（AppBookRequest 中 login-credential 且分类不是 content）

当前只有 navigation 分类 **2** 条用此形态；同分组的 `getAboutInfo` 用 `anonymousEndpoint`（`auth=public`）。`/api/app/*` 的 version / permission 分类用 `appEndpoint`，见片段 4。

```ts
{
  auth: "login-credential",
  categoryId: "navigation",
  envelope: "legacy",
  id: "appbook-<route 小写>",
  method: "GET",
  path: appBookPath("<Route>"),
  permissionCode: PERMISSION_CODES.<CODE>,
  responseExample: legacyEnvelope({<字段>: "<示例值>"}),
  sourceFile: appBookSource("<Route>"),
  summary: "<中文摘要>",
},
```

## 填入后逐项核对

| 检查项 | 核对方式 |
|---|---|
| `sourceFile` 文件存在 | `Read` 目标文件；测试会 `readFileSync` |
| `method` 与源文件导出一致 | 源文件有 `export const GET/POST`，且另一个方法不出现 |
| `id` 唯一 | 与 `API_EXPLORER_ENDPOINTS` 现有 id 比对 |
| `permissionCode` 有效 | 属于 `src/shared/Constants.ts` 的 `PERMISSION_CODES` |
| `auth` 与网关一致 | `APP_BOOK_REQUEST_CONTENT_SUFFIXES` / `APP_BOOK_REQUEST_ANONYMOUS_ROUTES` 二选一登记 |
| 参数名可核 | query 找 `searchParams.get()`；body 找 `readStringField()`；header 找真源文件 |
| 响应字段可核 | `data` 具名对象登记进测试 `named` 表；plain 字段登记进 `PLAIN_RESPONSE_FIELDS` |
| 分组注释数量 | 改对应 `// <分组> N` 的数字 |
| 测试标题数字 | **4 处**按新总数更新，位置与条件见 `references/endpoint-contract.md`「测试硬编码详表」 |
