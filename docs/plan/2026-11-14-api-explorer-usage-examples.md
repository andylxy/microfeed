# 功能：API Explorer 详情页新增使用示例与参数说明

- **状态**：已完成（用户裁定 A1 + B1 按 §8 六步一次实施；2026-11-15 第 3 次双轴复审 10 项 finding 按「补方案」分支修复并复验全 PASS；门禁待用户手动触发）
- **日期**：2026-11-14
- **关联**：[2026-11-14-api-explorer-app-catalog.md](./2026-11-14-api-explorer-app-catalog.md)（上一轮已完成的 29 端点目录功能）

## 当前值注记（2026-11-15 第 3 轮返工后实测）

本文 §5、§6、§8、§10 与各「完成记录」「复审修复记录」段里的数字，记录的是**各轮当时的实测值**，按 `AGENTS.md:48` 的反虚假报备要求不追溯改写。当前工作区的实测值如下，读本文时以本节为准：

| 项 | 当前值 | 历史段里的值 |
| --- | --- | --- |
| 双语 `api.explorerDetail` 叶子键 | **45 = 45** | §5、§8 第 2 步、各完成记录写 44（2026-11-14 / 第 3 次复审当时） |
| 组件字面量 `t()` | **45** 处，与 i18n 键集合完全一致 | §6、§8 第 3 步写 44 |
| 测试 `it()` | **29** 个 | §8 第 4 步写 26；「验收反馈返工记录」写 27 |
| 复制实现 | 页面示例块选区 + `document.execCommand("copy")` 单一路径，成功 / 拒绝双反馈 | §4、「验收反馈返工记录」写隐藏 textarea `copyText()`（第 1 版返工）；「第 4 次双轴复审修复记录」写标准 Clipboard API（第 2 版） |
| 全仓 `document.execCommand` 调用 | **1**（本组件 `copyExample`） | 「第 4 次双轴复审修复记录 → 当前实现」写 0；「验收反馈返工记录 → 证据」写 1（第 1 版返工当时） |
| 组件 `navigator.clipboard` | **0** 处 | 「第 4 次双轴复审修复记录 → 当前实现」写 1 |
| 组件 `showToast(` | **2** 处（1 成功 + 1 失败） | 「第 4 次双轴复审修复记录 → 当前实现」写 3 |
| 全仓 `navigator.clipboard.writeText` 调用点 | **8**（7 个 admin 组件 + `src/scripts/front-site.ts:20`） | 「第 4 次双轴复审修复记录 → 当前实现」写 9（含本组件）；第 4 次复审当时为 8；「遗留与范围边界」原写「7 处」，漏前台分享脚本 |
| `copyFailed` 可见文案 | 双语各 1 处，含「已选中 / selected」与 Ctrl / Cmd + C 指引 | 第 2 版写「请选中示例文本后手动复制」，要求用户自己选中 |
| 两条 Bug 的进程日志状态 | **🔧 修复中**，各关联独立 fix plan | 「验收反馈返工记录 → 改动清单」写 🟢 已修 |

「验收反馈返工记录」与「第 4 次双轴复审修复记录」两节记录第 1、2 版返工实现与当时证据，属历史记录，按反虚假报备要求不追溯改写。当前实现见文末「第 3 轮返工记录（2026-11-15 用户实测复制失败）」。

## 1. 需求与现状（量化）

用户要求在 `/admin/api/explorer/` 的右栏详情区补「API 使用示例 demo」与「参数说明」。

现状（`src/components/admin/api/ApiExplorerApp.tsx:135-218`）：单张 `AdminSectionCard` 内一个 `<dl>`，共 8 类行 → `method/path`、`summary`、`auth`、`permission`、`envelope`、`requiredParams`、`notes`、`sourceFile`。目录 `src/shared/ApiExplorerCatalog.ts` 记录 29 个端点的 `id / method / path / categoryId / summary / auth / permissionCode / envelope / requiredParams / headAlias / sourceFile`。

| 缺口 | 数量 | 说明 |
| --- | --- | --- |
| 请求示例（curl） | 0 / 29 | 29 个端点均无请求示例 |
| 响应示例 | 0 / 29 | 29 个端点均无响应示例 |
| 已展示的 query 参数 | 4 条 / 3 端点 | `GetBookChapter(bookId)`、`GetChapterContent(chapterId \| signatureId)`、`GetBookIdFang(bookId)` |
| 未展示的 body 字段 | 36 条 / 13 端点 | 全部 POST 端点，字段名来自 handler 与 helper 真源 |
| 未展示的 header | 4 类 | `Authorization: Bearer mflc_…`（17 端点必填）、`Content-Type: application/json`（13 端点）、`app-version`（8 端点条件必填 + 1 端点可选）、`X-Device-Id`（1 端点可选） |

## 2. 真源核准（29 端点，逐项）

核准范围：`src/pages/api/AppBookRequest/*.ts`（25）、`src/pages/api/app/*.ts`（4），以及被它们调用的 `src/server/tcm/app-auth.ts`、`app-account-binding.ts`、`app-third-party.ts`、`src/server/app/email-register/form.ts`、`src/server/app/bind-email/guard.ts`、`src/server/http.ts`、`src/server/cache/app-cache.ts`、`src/server/tcm/envelope.ts`、`src/server/auth/credential-login.ts`、`src/server/api/credential-bearer.ts`。

**量化汇总**：29 端点 = GET 16 / POST 13 / HEAD 别名 2；query 参数 4 条（3 端点）；body 字段 36 条（13 端点）；`{code,data,msg}` 三字段信封 25 / plain JSON 4；必填 `Authorization` 17 端点；`app-version` 条件必填 8 端点 + 可选 1 端点。内部的 `legacy` 枚举只表示三字段形状（沿自 `src/server/tcm/envelope.ts` 的旧 .NET 包装），29 个端点均为当前在用接口。

### 2.1 请求体字段（13 个 POST，36 条）

| 端点 | 字段（`:必填?`） | 真源 |
| --- | --- | --- |
| `login` | `username`:必填、`password`:必填、`verificationCode`:条件、`uuid`:条件 | `app-auth.ts:122-134` |
| `thirdPartyLogin` | `platform`:必填(`qq`)、`openid`:必填、`accessToken`:必填 | `app-third-party.ts:362-367` |
| `emailCodeGet` | `email`:必填、`purpose`:可选(缺省 `register`) | `emailCodeGet.ts:85,89`；`form.ts:19,25-31` |
| `emailCodeCheckout` | `email`:必填、`code`:必填、`purpose`:可选 | `emailCodeCheckout.ts:35,40,48` |
| `emailRegister` | `email`:必填、`code`:必填、`password`:必填(≥6) | `emailRegister.ts:45,49,50,54` |
| `checkEmailRegistered` | `email`:必填 | `checkEmailRegistered.ts:43` |
| `emailPwdResetSend` | `email`:必填、`verificationCode`:条件、`uuid`:条件 | `emailPwdResetSend.ts:67,74,75` |
| `emailPwdResetCheckout` | `email`:必填、`code`:必填 | `emailPwdResetCheckout.ts:34,39` |
| `emailPwdResetCommit` | `email`:必填、`code`:必填、`password`:必填(6–128 位含数字) | `emailPwdResetCommit.ts:60,65,70,74` |
| `bindAccount` | `email`:必填、`password`:必填 | `app-account-binding.ts:137-138` |
| `bindEmailSend` | `email`:必填、`password`:二选一、`openid`:二选一、`accessToken`:二选一 | `bindEmailSend.ts:60,85`；`bind-email/guard.ts:85,108-109` |
| `bindEmailCommit` | `email`:必填、`code`:必填、`password`:二选一、`openid`:二选一、`accessToken`:二选一 | `bindEmailCommit.ts:67,79`；`guard.ts:85,108-109` |
| `unbindAccount` | `provider`:必填(`qq`) | `app-account-binding.ts:216-217` |

条件必填 = `loginMethods.captchaEnabled` 打开时必填（`app-auth.ts:132`）；二选一 = 再认证可用口令，也可用第三方票据（`guard.ts:85,108-109`）。

### 2.2 请求头（4 类）

| 头 | 覆盖端点 | 必填性 | 真源 |
| --- | --- | --- | --- |
| `Authorization: Bearer <mflc_token>` | 17（12 `login-credential` + 5 `self`） | 必填 | `credential-bearer.ts:83-86`、`credential-login.ts:41-53`、`middleware.ts:281-285` |
| `Content-Type: application/json` | 13（全部 POST） | 必填 | 各 POST 端点 `request.json()` / `readJsonBody` |
| `app-version` | 8 个内容端点 | 条件必填（地板 > 0 时缺失返回 426） | `src/server/rbac/guard.ts:108-115` |
| `app-version` | `app/version` | 可选（缺头按旧客户端算 `force`，仍返回 200） | `app/version.ts:110-114` |
| `X-Device-Id` | `app/version` | 可选 | `src/server/rbac/resolve.ts:173` |

`mflc_` 令牌只走 `Authorization` 头，无 cookie 通道（`credential-bearer.ts:83-86`）。

### 2.3 响应形状

- 25 个 legacy：`appEnvelope(data)` = `{"code":200,"data":…,"msg":"请求成功"}`（`envelope.ts:11-12`）；`data` 为对象/数组表示成功，为字符串表示失败文案（`app-auth.ts:99`）。`cachedAppResponse` 内部统一包装（`app-cache.ts:105`）。
- 4 个 plain 端点已核准字段：`app/version`（`downloadUrl`、`force`、`latestVersionCode`、`latestVersionName`、`md5`、`minVersionCode`、`updateLog`，`version.ts:115-126`）、`app/announcements`（`{"announcements":…}`，`announcements.ts:65`）、`app/search-permission`（`{"global":…,"book":…}`，`search-permission.ts:42`）、`app/mingci-permission`（`{"allowed":…}`，`mingci-permission.ts:42`）。
- 代表性 legacy `data`：`login` → `LoginOutPut`（`Token`、`Account`、`Email`、`Name`、`Img`、`UserName`、`EmailUsable`、`DefaultModule`、`ModuleList`，`app-auth.ts:84-94`）；`getPicCaptcha` → `ValidCodeBase64`/`ValidCodeReqNo`/`IsCode`（`getPicCaptcha.ts:21-25`）；`getLoginMethods` → `loginEnabled`…`updatedAtMs`（`getLoginMethods.ts:15-25`）；`getAccountBindings` → `Bindings`/`EmailUsable`/`HasPassword`/`QqBound`（`app-account-binding.ts:113-121`）；`unbindAccount` → `{"QqBound":0}`（`app-account-binding.ts:233`）；若干注册/找回端点成功时 `data` 为 `{}` 或 `{"ok":true}`。
- **A1 补充核准（第 3 次双轴复审后回填）**：实现里另有 6 处具名 `data` 已逐项追到真源，第 1 版 §2.3 清单漏列，补入后与实现一致 —— `GetTipsStyleConfig` → `{styles:{},version:0}`（`GetTipsStyleConfig.ts` 返回样式字典）；`GetAllMingCi` → `[]`（`GetAllMingCi.ts:28` 无权限时 fail-closed 空数组）；`emailCodeCheckout` / `emailPwdResetCheckout` → `{"ok":true}`（两个校验端点）；`bindEmailCommit` → `{"email":…}`（`bindEmailCommit.ts`）；`thirdPartyLogin` 与 `bindAccount` 复用 `login` 的 `LoginOutPut` 九字段（`app-third-party.ts`、`app-account-binding.ts` 的成功票据）。这 6 处**字段均来自 handler 真源、非编造**；其余端点仍按 A1 写 `data:{}` 并附「业务数据按端点而异」说明。

### 2.4 数据异常登记册（7 条，全部核准后写入展示口径）

1. **envelope 旧注释过时**：`envelope.ts:6-9` 写「14 个路由中 10 个经此包装，4 个直接返回原始结构，不走包装」；`app-cache.ts:105` 证实 `cachedAppResponse` 统一 `appEnvelope`。展示按 25 个 legacy 处理，不引用该旧注释。
2. **缺参错误不走信封**：3 个内容 GET 缺参返回 plain 400 `{"error":"missing bookId"}`（`GetBookChapter.ts:25`、`GetBookIdFang.ts:18`）/ `{"error":"missing chapterId"}`（`GetChapterContent.ts:28`），另 `invalid bookId` 也是 400（`GetBookChapter.ts:31`）。第 1 版把 `GetChapterContent` 的 error 文本写成了两参数拼接形式，与源文件不符，复审时按真源更正为单参数。参数说明行须标注，示例区须单列错误响应。
3. **同名头两种语义**：`app-version` 在 8 个内容端点是版本门条件必填，在 `app/version` 是可选且缺头仍 200（`guard.ts:69-72`）。禁止用一句全局说明合并。
4. **条件必填字段**：`verificationCode` / `uuid` 只在 `captchaEnabled` 时必填；`purpose` 缺省 `register` 且白名单只认 `register`（`form.ts:19,30-31`；`emailCodeGet.ts:94`）。
5. **二选一字段**：`GetChapterContent` 的 `chapterId` / `signatureId`、`bindEmailSend` / `bindEmailCommit` 的口令与第三方票据，均为二选一，标注成「任一必填」。
6. **字段名大小写不敏感**：`readStringField` 大小写不敏感（`src/server/http.ts:26-33`），Android Gson 发 `userName` / `passWord`（`app-auth.ts:119-121`）。示例统一写小写规范名，参数说明注明兼容。
7. **HEAD 别名**：仅 `app/version`、`app/announcements` 有 `export const HEAD = GET`（`version.ts:129`、`announcements.ts:77`），示例区沿用现有 `notes` 行，不重复发明。

## 3. 数据契约（SSOT 扩展，`src/shared/ApiExplorerCatalog.ts`）

```ts
export type ApiExplorerParamLocation = "query" | "body" | "header";

/** 参数说明行；`required` 三态表达必填 / 可选 / 条件必填。 */
export interface ApiExplorerParam {
  in: ApiExplorerParamLocation;
  name: string;
  required: "yes" | "no" | "conditional";
  example: string;
  note: string;
}

/** 响应示例统一用结构化对象承载，展示层只做 JSON.stringify 格式化。 */
export type ApiExplorerResponseExample = Record<string, unknown>;

export interface ApiExplorerEndpoint {
  // 既有 11 个字段保持不变
  /** 端点特有的参数；通用鉴权头由 apiExplorerParameters() 按 auth / method / path 派生。 */
  params?: ApiExplorerParam[];
  /** 成功响应示例对象，字段来自真源；29 个端点全部有值。 */
  responseExample: ApiExplorerResponseExample;
  /** 缺参错误响应示例；仅 3 个内容 GET 有值，为纯 JSON 400、不使用三字段信封。 */
  errorExample?: ApiExplorerResponseExample;
  /** 示例补充说明（条件必填触发条件、二选一等）。 */
  exampleNote?: string;
}

export function apiExplorerParameters(endpoint: ApiExplorerEndpoint): ApiExplorerParam[];
export function buildApiExplorerCurl(endpoint: ApiExplorerEndpoint): string;
export function hasApiExplorerVersionGate(endpoint: ApiExplorerEndpoint): boolean;
```

设计口径：

- `requiredParams` 现有 4 条 query 迁入统一 `params` 数组，`requiredParams` 字段删除（保持单一数据源，避免两处维护同名参数）。三种位置共用单一 `param(location, …)` 构造，不写 3 份同形 helper。
- `Authorization` / `Content-Type` / `app-version` 三类通用头由 `apiExplorerParameters()` 按 `auth`、`method`、`path` 派生，端点数据里只写端点特有项（`X-Device-Id` 等）。派生规则写在 shared 层纯函数，测试对 `middleware.ts` / `src/server/rbac/guard.ts` / `src/server/api/credential-bearer.ts` 的判定口径做断言：版本门前缀从 `middleware.ts` 真源抽出，不在测试里硬编码。
- curl 由 `buildApiExplorerCurl()` 纯函数派生，输入 `method` / `path` / `params` / `auth`，输出单行或多行字符串。29 份 curl 不手写，避免同一逻辑重复 29 次。
- `responseExample` 逐端点写结构化对象，字段必须来自 §2.3 真源，禁止编造；展示层只做 `JSON.stringify`，组件与测试都不再 `JSON.parse`。`errorExample` 仅 3 个内容 GET 有值，`error` 文本对照各源文件 400 分支。

## 4. UI 落点（`src/components/admin/api/ApiExplorerApp.tsx`）

现有 `<dl>`（`DEFINITION_LIST_CLASS = "grid gap-x-6 gap-y-3 sm:grid-cols-2"`，`docs/zh/07-frontend-and-styles.md:33`）保留 7 类行，退役 `requiredParams` 行（参数统一移到新卡展示），在同张卡之后追加 2 张 `AdminSectionCard`：

1. **参数说明**：`<table className="w-full text-sm">` + `<thead className="bg-muted/40 text-left text-xs text-muted-foreground">` + `<th className="px-4 py-2 font-medium">`（`AnnouncementsApp.tsx:346-367` 范式），5 列 = 参数名 / 位置 / 必填 / 示例值 / 说明。无额外参数时显示 `paramsNone`。占位符说明 `placeholderNote` 放卡内 `<p>`。
2. **使用示例**：curl、成功响应、错误响应各用一个 `<pre className="max-h-80 overflow-auto rounded-lg bg-muted p-3 text-xs">`（`WebhookDeliveriesApp.tsx:174` 范式，共 3 个）；错误响应示例按 `errorExample !== undefined` 条件渲染，仅 3 个内容 GET 出现，说明 `errorResponseNote` 放同一卡内 `<p>`。复制按钮用标准 `navigator.clipboard.writeText` 单一路径 + `.then(onFulfilled, onRejected)` 双反馈：API 缺失时直接显示 `copyFailed` 错误 toast，写入被拒时由 rejection 分支显示同一提示，仅 Promise fulfilled 才置 `copied` 并弹成功 toast；`onClick={copyExample}` 不丢弃 Promise。第 1 版曾改用 `document.execCommand("copy")` 文档选区，第 4 次复审判定该废弃 API 未覆盖根因并已移除，详见文末「第 4 次双轴复审修复记录」。`AdminSectionCard.description` 是必填 prop，三张卡统一传当前端点 `path` 作上下文，不把说明文案塞进 `description`。

不新增组件文件、不改 `AdminGroupTree` / `AdminTreeNavLayout` / `AdminSectionCard` / `index.astro`、不发起网络请求、不加页面/权限码/迁移/ADR、不碰 OpenAPI 生成产物。

## 5. i18n（`src/shared/i18n/en.ts` 与 `zh-CN.ts` 的 `api.explorerDetail`）

现有 27 个叶子键中删除 3 个随 `requiredParams` 字段退役的死键（`param.query`、`requiredParams`、`requiredParamsNone`），新增 20 个叶子键，最终两侧各 **44 个叶子键**，组件 **44 处**字面量 `t()`：

`example`、`responseExample`、`parameters`、`paramName`、`paramLocation`、`paramRequired`、`paramExample`、`paramNote`、`paramsNone`、`copyExample`、`copied`、`requiredYes`、`requiredNo`、`requiredConditional`、`paramKinds.query`、`paramKinds.body`、`paramKinds.header`、`placeholderNote`、`legacyEnvelopeNote`、`errorResponseNote`。

其中 `paramKinds` 是 3 键对象（计 3 个叶子），其余 17 个是平铺键，合计 20 个叶子。`legacyEnvelopeNote` / `errorResponseNote` / `placeholderNote` 是静态说明文案，不含 `{{}}` 占位符，避免 `check-i18n.ts` 的 placeholder mismatch。

## 6. 测试（`tests/unit/components/api-explorer-catalog.test.ts`）

按 `docs/zh/09-new-module.md:132`（不写「复述实现」的测试）约束，断言一律对照外部真源：

- 逐端点读 `sourceFile` 源文件文本，断言 `params` 里每个 body 字段名都能在该端点或其 helper 的 `readStringField(..., "X")` / `body.X` 中找到；`in:"query"` 的字段名对应 `url.searchParams.get("X")`。
- 断言派生头与网关真源口径一致：`src/middleware.ts` 抽出版本门前缀、`src/server/rbac/guard.ts` 抽 `app-version` / 426、`src/server/api/credential-bearer.ts` 抽 `authorization` / `Bearer`；`Authorization` 覆盖 17 端点、`Content-Type` 覆盖 13 个 POST、`app-version` 条件必填 8 + 可选 1。
- 断言 29 个 `responseExample` 是结构化对象且可 `JSON.stringify`，legacy 25 个含 `code/data/msg`、plain 4 个不含 `code`；4 个 plain 与 5 个具名 legacy `data` 的字段名逐个对照源文件。
- 断言仅 3 个内容 GET 有 `errorExample`，其 `error` 文本可在各源文件 400 分支找到。
- 断言 `buildApiExplorerCurl()` 的 query / header / body 三段**结构与参数说明表一致**（body 段 `JSON.parse` 后键集合对照），不逐字复述拼装模板。
- 断言双语 `explorerDetail` 用 `src/shared/i18n/index.ts` 的 `flatten()` 得到**完整路径**键并对称，组件 44 处 `t()` 字面量按完整路径逐个可解析且无死键；不手写 TS 源码解析（`AGENTS.md:95` / `core-rules.md:55` 禁手写 parser 解析成熟格式）。

测试只写不跑。

## 7. 影响面

| 类型 | 文件 |
| --- | --- |
| 修改 | `src/shared/ApiExplorerCatalog.ts`、`src/components/admin/api/ApiExplorerApp.tsx`、`tests/unit/components/api-explorer-catalog.test.ts`、`src/shared/i18n/en.ts`、`src/shared/i18n/zh-CN.ts` |
| 不改 | `src/pages/[adminPath]/api/explorer/index.astro`、`src/shared/Constants.ts`、`src/server/**`、`src/shared/OpenApiDocument.ts`、既有 admin 组件 |
| 文档 | 本 plan、`docs/plan/featureList.md`、`.scratch/api-explorer-app-catalog/`（若生成工单）、`.workbuddy/memory/2026-11-14.md` |

新增文件：否（除非用户选择走工单流程，则在 `.scratch/<slug>/` 下建票据）。

**跨轮口径说明（第 3 次双轴复审补）**：上表「不改 `index.astro`」「新增文件：否」指**本轮功能**的改动边界。由于前两轮目录功能的改动尚未提交（本任务 0 个 commit），`git diff HEAD` 里仍会出现 `index.astro` 的 11 行改动，以及 `ApiExplorerCatalog.ts` / `ApiExplorerApp.tsx` / `api-explorer-catalog.test.ts` 3 个未跟踪新增文件；它们都是上一轮产物（见 `2026-11-14-api-explorer-app-catalog.md` 与工单 04），本轮只在原文件上整份重写，未新建仓库文件。本 plan 自身是本轮新增的 1 个文档文件。

## 8. 实施清单（原子化，已按 A1 + B1 一次写完整，并补第 3 次复审修复）

1. [x] 扩展 `ApiExplorerCatalog.ts`：`ApiExplorerParam` 扩为 3 种 `in` + 3 态 `required`；29 端点补 `params`（query 4 条 + body 36 条 + `X-Device-Id` 1 条）、`responseExample`（29 条结构化对象）、`errorExample`（3 条）、`exampleNote`（12 条）；加 `apiExplorerParameters()`、`buildApiExplorerCurl()`、`hasApiExplorerVersionGate()` 三个纯函数，退役 `requiredParams` 字段；三种参数位置共用单一 `param()` 构造。
2. [x] 双语 `en.ts` / `zh-CN.ts` 删 3 个死键、加 20 个叶子键，两侧各 44 个（第 3 次复审未新增/删除键，只改使用位置）。
3. [x] `ApiExplorerApp.tsx` 追加「参数说明」表 +「使用示例」区（curl / 成功响应 / 错误响应 3 个 `<pre>`）+ curl 复制按钮；`labels` 44 处字面量 `t()`；`<dl>` 退役 `requiredParams` 行；两条说明从 `description` 移入卡内 `<p>`。
4. [x] 重写 `tests/unit/components/api-explorer-catalog.test.ts`：**26 个 `it()`** 真源对照断言（body 字段名对照 `readStringField`、query 对照 `searchParams.get`、派生头对照 3 个网关源文件、响应示例结构/字段、错误响应文本、curl 三段结构、双语用 `flatten()` 完整路径）。第 1 版按 10 + 11 = 21 条记账，与当时实测 25 不符，复审后按当前实测 26 条同步。
5. [x] 同步本 plan 的完成记录、`featureList.md` 状态、memory。
6. [x] 只读探针复跑至全 PASS + `git diff --check` exit 0；探针放 `.agent-tmp/`，跑完删除。

**第 3 次双轴复审后的 8 组修复动作（2026-11-15，用户「进入执行」授权，裁定「补方案」）**：Standards 轴 5 项 + Spec 轴 5 项，其中 Standards-1（手写 parser 绕行 `flatten()`）与 Spec-c2（扁平叶名漏检）合并为 1 组；Standards-5（端点 id 散落）按「最小改动取舍」保留，理由见 §11。实际修复 9 项 finding：

| # | 来源 | 修复 |
| --- | --- | --- |
| 1 | Standards-1 + Spec-c2 | 测试删手写 `indexOf` + 正则解析，改用 `flatten(en/zhCN)` 完整路径比对；组件 `t()` 逐个按完整路径解析 |
| 2 | Standards-2 | 3 个同形 `query/body/header` helper 合并为单一 `param(location, …)`，45 处调用点同步 |
| 3 | Standards-3 + Spec-a2 | curl 断言改结构对照；派生头断言改对照 `middleware.ts` / `rbac/guard.ts` / `credential-bearer.ts`，前缀从真源抽取 |
| 4 | Standards-4 | 响应示例从 JSON 文本（原 `string` 类型）改为 `ApiExplorerResponseExample` 结构化对象；删组件与测试两处 `JSON.parse` |
| 5 | Spec-a1 | 3 个内容 GET 加 `errorExample`，错误响应示例单列第 3 个 `<pre>`；`placeholderNote` / `errorResponseNote` 移入卡内 `<p>` |
| 6 | Spec-a2 | §8 第 4 步数字由 21 同步为实测 26 |
| 7 | Spec-b1 | §7 补跨轮口径说明，解释 `index.astro` 与 3 个未跟踪文件属上一轮产物 |
| 8 | Spec-c1 | §2.3 补 6 处具名 `data` 真源清单；§2.4 把 `GetChapterContent` 的错误文本按 `GetChapterContent.ts:28` 更正为 `missing chapterId` |

## 11. 复审判断项取舍（Standards-5）

Standards 轴第 5 项（**Shotgun Surgery**：端点 id 与字段清单散落 `ApiExplorerCatalog.ts:230-451` 与测试 `PLAIN_RESPONSE_FIELDS` / `named` / 硬编码 id 列表）按「最小改动取舍」**保留现状、不收敛**，理由量化：`PLAIN_RESPONSE_FIELDS`（4 个 id）与 `named`（5 个 id）是测试用来对照 handler 源文件的**外部锚点清单**，共 9 个 id；把它们搬进 catalog 会让测试从「目录 ↔ 源文件」变成「目录 ↔ 目录自身」，削弱 `docs/zh/09-new-module.md:132` 要求的外部真源对照，且需新增 1 个仅服务测试的导出。其余 3 处硬编码 id（3 个 query 端点、3 个无额外参数端点、3 个错误响应端点）同理，共 9 个 id，全部与 `APP_BOOK_REQUEST_ROUTES` 的派生结果交叉验证。若日后端点数量变动导致维护成本可量化上升，再单独收敛。

## 9. 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行运行 `yarn test` / `typecheck` / `check` / 构建 / dev server。
- 自验用只读探针，把数字写进本 plan 完成记录。
- [x] 写出对应测试（不运行）
- [x] 只读探针数字已记录

## 10. 需拍板的 2 个决策

| 决策 | 选项 | 影响 | 推荐 |
| --- | --- | --- | --- |
| A · legacy 响应示例粒度 | **A1** 25 个 legacy 用统一信封骨架；§2.3 已核准 `data` 形状的端点写具体值（5 个具名 `data` 结构 + 注册/找回族已标注 `{}` 与 `{"ok":true}` 的端点），其余 `data` 写 `{}` 并注明「业务数据按端点而异」；<br>**A2** 再核准 25 个 legacy 端点各自的完整 `data` 结构并逐条写出 | A1 展示口径保守，不编造未核准字段；A2 信息更全，需追加一轮 `getAppBookChapters` / `getAppBookFang` 等数据层返回字段的核准 | **A1** |
| B · 是否加 curl 一键复制 | **B1** 加（点按钮自动选中示例文本并执行复制命令 + 成功 / 失败两条 toast；i18n 键 2 个 → 3 个）；<br>**B2** 不加，只展示代码块 | B1 让示例可直接取用；B2 改动面更小 | **B1** |

**用户裁定（2026-11-14「进入执行」）**：A1 + B1。按 §8 六步一次实施完毕。若日后要 A2，需补一轮 §2.3 的数据层字段核准并把数量写进本 plan。

B1 的落地实现经 3 轮返工（第 1 版隐藏 textarea + `document.execCommand` → 第 2 版标准 Clipboard API 双反馈 → 当前页面示例块选区 + `document.execCommand("copy")`，选区在复制前建立并保留）；表中 B1 描述按当前实现同步，决策结论仍是 A1 + B1。第 2 版被用户实测否定：点击只显示 `copyFailed` toast，说明 `navigator.clipboard.writeText` 在该访问环境不可用。

**第 3 次双轴复审裁定（2026-11-15「进入执行」）**：Spec (c)1 的 A1 越界按**「补方案」**处理 —— §2.3 补 6 处具名 `data` 真源清单，展示实现保持不动（字段本来就在 handler 里，回退会丢失已核准信息）；Standards-5（Shotgun Surgery）按「最小改动取舍」保留，理由见 §11。其余 8 项 finding 全部修复，清单见 §8 表。

## 完成记录（已绑真实证据）

**实际改动文件**（`git diff --stat`，2026-11-14 实测）：

```text
 docs/plan/featureList.md                       |  2 +
 src/pages/[adminPath]/api/explorer/index.astro | 11 +++---
 src/shared/i18n/en.ts                          | 53 +++++++++++++++++++++++++-
 src/shared/i18n/zh-CN.ts                       | 53 +++++++++++++++++++++++++-
 4 files changed, 111 insertions(+), 8 deletions(-)
```

- `index.astro` 那 11 行属上一轮目录功能的改动，本轮未再触碰。本轮改动 = `featureList.md` 1 行 + `en.ts` / `zh-CN.ts` 各 53 行（删 3 死键、加 20 键）。
- **未跟踪文件**（`git status --short`）：本 plan `docs/plan/2026-11-14-api-explorer-usage-examples.md` 为本轮新增；`src/shared/ApiExplorerCatalog.ts`（23310 字节）、`src/components/admin/api/ApiExplorerApp.tsx`（13056 字节）、`tests/unit/components/api-explorer-catalog.test.ts`（17325 字节）是上一轮目录功能新增、本轮整份重写，未入 `git diff` 统计。`.scratch/` 与 `.workbuddy/memory/` 按项目约定不入库。

**证据 1**：`git diff --check` exit 0（2 条 LF→CRLF warning，非错误）。

**证据 2**：只读探针 `.agent-tmp/api-explorer-usage-probe.mjs` 共 51 项 —— 第 1 轮 **47 PASS / 4 FAIL**（A8 探针判据把扁平叶键当唯一键；D4–D6 文档当时未同步）；修探针为完整路径判据 + 同步文档后第 2 轮 **50 PASS / 1 FAIL**（仅 D4 完成记录占位符）；写入完成记录后第 3 轮 **51 PASS / 0 FAIL**；删脚本前第 4 轮回归同为 **51 PASS / 0 FAIL**。51 项分 4 组：A 双语与字面量 8、B 分层与既有范式 12、C 目录数据与真源对照 25、D 差异与文档 6。

**结果**：29 端点全部具备 curl 请求示例、响应示例与参数说明表；双语各 44 个叶子键、组件 44 处字面量 `t()` unresolved=0；参数行 query 4 / body 36 / header 40（派生 39 + 端点特有 1）；29 个 `responseExample` 为结构化对象且可 `JSON.stringify`，legacy 25 含 `code/data/msg`、plain 4 不含 `code`；3 个内容 GET 有 `errorExample`；29 段 curl 的 query / header / body 三段与参数说明表一致。

**遗留**：门禁未跑（待用户手动触发 `.microfeed-gate-subset`）；未 commit / push / 建分支；探针跑完删除。

---

## 第 3 次双轴复审修复记录（2026-11-15，用户「进入执行」授权）

**审查基线**：`HEAD 560519c` + 全部未提交改动（本任务 0 commit）；Spec 源 = 本 plan；Standards 源 = `AGENTS.md` / `docs/agents/core-rules.md` / `docs/zh/07-frontend-and-styles.md` / `docs/zh/09-new-module.md` 等。两轴独立子代理、全程只读、报告原样并列未合并。Standards 5 项（1 硬违规 + 4 判断项）、Spec 5 项（2 缺失 + 1 蔓延 + 2 实现有误），合计 10 项。

**裁定**：Spec (c)1 走「补方案」（§2.3 补 6 处具名 `data` 真源清单，展示实现不动）；Standards-5 按最小改动取舍保留，理由见 §11。其余 8 项合并为 8 组修复动作（§8 表、spec 预检修正 19–26），9 项 finding 全部修复并复验。

**实际改动文件**（`git diff --stat`，2026-11-15 实测）：

```text
 docs/plan/featureList.md                       |  2 +
 src/pages/[adminPath]/api/explorer/index.astro | 11 +++---
 src/shared/i18n/en.ts                          | 53 +++++++++++++++++++++++++-
 src/shared/i18n/zh-CN.ts                       | 53 +++++++++++++++++++++++++-
 4 files changed, 111 insertions(+), 8 deletions(-)
```

- 已跟踪 4 文件与上一轮**完全相同**：本轮未改 `en.ts` / `zh-CN.ts` / `index.astro` / `featureList.md`（44 个 i18n 键集合不变，只改组件里的使用位置）。
- 本轮改的是 4 个未跟踪文件（整份重写）+ 文档/票据，字节数变化：`ApiExplorerCatalog.ts` 23310 → **24082**、`ApiExplorerApp.tsx` 13056 → **13717**、`api-explorer-catalog.test.ts` 17325 → **20308**、本 plan 18808 → **25252**。

**证据 1**：`git diff --check` exit 0（2 条 LF→CRLF warning 非错误）。

**证据 2**：只读探针 `.agent-tmp/api-explorer-review-probe.mjs` 共 **64 项**（A 目录数据 28、B 组件 13、C 测试 11、D 文档与差异 12）—— 第 1 轮 **54 PASS / 10 FAIL**（9 项文档尚未同步 + 1 项探针把注释里的 `JSON.stringify` 当成调用）、第 2 轮 **63 PASS / 1 FAIL**（§8 修复表里残留旧错误文本）、第 3 轮 **64 PASS / 0 FAIL**、删脚本前第 4 轮回归同为 **64 PASS / 0 FAIL**。

**证据 3**：复审后的关键数字 —— 29 端点 / auth 12,12,5 / GET 16 POST 13 / legacy 25 plain 4 / 5 组 3,6,16,2,2 / 11 个权限码；29 个 `responseExample` 全为对象且可序列化；`errorExample` 3 端点，文本对照 `GetBookChapter.ts:25` / `GetChapterContent.ts:28` / `GetBookIdFang.ts:18`；派生头 `Authorization` 17 / `Content-Type` 13 / `app-version` 9（8 conditional + 1 no）；catalog 单一 `param()` helper、仅 1 处 `JSON.stringify` 调用（curl payload）；组件 44 处 `t()` 完整路径解析 unresolved=0、3 个 `<pre>`、0 处 `JSON.parse`；测试 26 个 `it()`、0 处手写 TS 解析；双语 44=44 完整路径对称、0 死键；29 个 `sourceFile` 全存在。

**遗留（复审后）**：门禁未跑（待用户手动触发 `.microfeed-gate-subset`）；未 commit / push / 建分支；Standards-5 按 §11 理由保留；探针跑完删除。

---

## 验收反馈返工记录（2026-11-15，用户人工验收提出 2 条）

> **历史记录**：本节记录第 1 版返工实现（`copyText()` + `document.execCommand("copy")`）与当时的探针证据。第 4 次双轴复审 Spec (c)7 判定该实现未覆盖根因，当前实现见文末「第 4 次双轴复审修复记录」。本节里的实现描述、数字与状态是当时的实测值，按反虚假报备要求不追溯改写；当前值见「当前值注记」。

### 现象

1. 「响应信封 → 旧版信封：code、data、msg 三字段」与「请求示例 → 必填 query 参数缺失时返回纯 JSON 400 错误体，不走旧版信封」两处提示，被指出「这些都是当前使用的，为什么说是旧版」。
2. 「复制请求示例」按钮点击后无任何效果。

### 根因

1. **措辞错误**：`legacy` 在本项目是**信封形状**术语，指 `{code, data, msg}` 沿自旧 .NET 后端的 `Json(...)` 包装（`src/server/tcm/envelope.ts:1-12` 原文「旧后端统一响应包装」），`tests/worker/tcm-app-routes.test.ts:219` 与 `tests/worker/app-request-quota.test.ts:110` 也用 `legacy envelope` 称这个形状。把它直译成中文「旧版」后，把**格式来源**误写成了**接口版本**，而目录里的 29 个端点（25 个 `/api/AppBookRequest/*` + 4 个 `/api/app/*`）都是当前在用接口。内部枚举 `envelope: "legacy" | "plain"` 与项目既有口径一致，保留；只改用户可见文案。
2. **Promise rejection 被吞**：`copyExample` 用 `await navigator.clipboard.writeText(...)`，Clipboard API 仅在 secure context 可用，在 HTTP 站点与 iframe 权限策略下 `navigator.clipboard` 为 undefined 或 `writeText` 抛 `NotAllowedError`；`onClick={() => void copyExample()}` 的 `void` 丢弃 Promise 且无 rejection 处理，`setCopied(true)` 与 `showToast(...)` 都排在 `await` 之后，因此图标、按钮文案、toast 三项反馈全部不触发。`Toaster` 已由 `AdminShell.astro:209` 的 `client:load` 挂载，排除 toast 未挂载这一原因。

### 修复（一次写完整，改动 7 个文件）

| 文件 | 改动 | 条数 |
| --- | --- | --- |
| `src/shared/i18n/zh-CN.ts` | `envelopeLegacy` / `legacyEnvelopeNote` / `errorResponseNote` 改「三字段信封」；新增 `copyFailed` | 3 改 + 1 增 |
| `src/shared/i18n/en.ts` | 同上英文改 `Three-field envelope` / `three-field envelope`；新增 `copyFailed` | 3 改 + 1 增 |
| `src/shared/ApiExplorerCatalog.ts` | 3 处 `exampleNote` 的「不走 legacy 信封」→「不使用三字段信封」；3 条注释同步；`envelope` 字段补形状与在用状态说明 | 3 + 3 + 1 |
| `src/components/admin/api/ApiExplorerApp.tsx` | 新增 `copyText()`（文档选区 `document.execCommand("copy")`，返回 boolean）；`copyExample` 改同步函数，被拒时显示 `copyFailed` 错误 toast 并直接返回；`onClick` 去掉 `void`；新增 `copyFailed` 字面量 `t()` | 5 处 |
| `tests/unit/components/api-explorer-catalog.test.ts` | 新增 1 个 `it()`：双语 `explorerDetail` 值无「旧版 / legacy / deprecated / outdated」，`exampleNote` 无「旧版 / legacy 信封」 | +1，`it()` 26 → 27 |
| `docs/plan/2026-11-14-api-explorer-usage-examples.md` | §2 量化汇总、§3 契约注释、§4 复制方案 3 处口径同步 + 本记录 | 3 + 1 节 |
| `docs/bugs/bugsList.md` | 2 行（🟡 定位中 → 🟢 已修，各行注明证据） | +2 行 |

复制逻辑改为单一路径的文档选区写入：无 `try/catch`、无 fallback、不伪造成功；浏览器拒绝时给出明确错误提示，符合 fast-fail。

### 证据

- `git diff --check` exit 0（`docs/plan/featureList.md` 与 `index.astro` 各 1 条 LF→CRLF warning，非错误）。
- `git diff --stat`（已跟踪文件，2026-11-15 最终实测）：`5 files changed, 115 insertions(+), 8 deletions(-)`；相对上一轮 111+/8- 的增量 4 行 = `en.ts` / `zh-CN.ts` 各 +1 行（`copyFailed`，此时 4 files / 113+ / 8-）+ `bugsList.md` +2 行（5 files / 115+ / 8-）。
- 未跟踪文件字节数（2026-11-15 实测，上一轮 → 本轮）：`ApiExplorerCatalog.ts` 24082 → **24408**、`ApiExplorerApp.tsx` 13717 → **14397**、`api-explorer-catalog.test.ts` 20308 → **20957**。
- 只读探针 `.agent-tmp/api-explorer-feedback-probe.mjs` 共 **26 项**：第 1 轮 **24 PASS / 2 FAIL**（判据把注释里的「不使用三字段信封」与 `copyFailed` 键名重复计数）；修判据后第 2 轮 **26 PASS / 0 FAIL**；写入本记录后第 3 轮 **25 PASS / 1 FAIL**（判据把本记录引用的旧文案当成正文残留，改为只扫「验收反馈返工记录」之前的方案正文）；第 4 轮回归 **26 PASS / 0 FAIL**。4 个 FAIL 全为探针判据错误，源码改动未因此回退。关键数字：双语 `explorerDetail` 叶子键 **45 = 45**（原 44 + `copyFailed`）、组件字面量 `t()` **45** 处且集合与 i18n 完全一致、组件 `navigator.clipboard` **0** 处、`execCommand("copy")` **1** 处、catalog `exampleNote` 命中「不使用三字段信封」**3/12** 行、测试 `it()` **27** 个。探针跑完删除。

### 遗留与范围边界

- 门禁未跑（待用户手动触发 `.microfeed-gate-subset`）；测试只写不跑；未 commit / push / 建分支；页面复制效果待用户人工验收。
- 第 4 次复审 Spec (a)4 核出复审当时全仓 **8 个调用点**：7 个 admin 组件（`AdminAboutDialog.tsx:92`、`WebhookOverviewApp.tsx:104`、`WebhookEventExplorerApp.tsx:183`、`WebhookEndpointsApp.tsx:233`、`ThemesApp.tsx:413`、`LoginCredentialsPanel.tsx:167`、`AdminCopyableUrl/index.tsx:17`）+ 1 个前台分享脚本 `src/scripts/front-site.ts:20`（`:19` 是 API 存在性判断，不是调用点；该脚本已有 `.then(done).catch(done)`）。原写「7 处」漏了前台这 1 处，本行按实测更正。本轮把 API Explorer 组件改回标准 Clipboard API 后，全仓为 **9 个调用点**（多本组件 `copyExample` 1 处）。7 个 admin 组件在同样环境下会有相同现象，本轮按任务范围未改动，需要统一修复须另行确认。

---

## 第 4 次双轴复审修复记录（2026-11-15，用户「进入执行」授权）

**审查基线**：`HEAD = 560519c`，本任务 0 commit；改动集 = `git diff HEAD`（5 files / 115+ / 8-）+ 5 个未跟踪新文件全文。两轴独立子代理、全程只读、报告原样并列未合并。

**finding 汇总**：Standards **2 硬违规 + 4 判断项**；Spec **9 项（a 4 / b 2 / c 3）**。轴内最严重：Standards H1/H2（bugsList 两行 🟢 缺独立 fix plan 与合规证据）、Spec (c)7（`execCommand` 未覆盖根因）。

### 修复表（15 行覆盖 Standards 6 项 + Spec 9 项）

| # | 来源 | 处理 |
| --- | --- | --- |
| 1 | Standards H1 | 新建独立 fix plan `docs/plan/2026-11-15-fix-api-explorer-envelope-wording-and-copy.md`（复制 `fix-plan-template.md` 结构，含「完成记录」段），bugsList 2 行「关联 Plan」改指该文件；2 行状态由 🟢 已修回写 🔧 修复中，注明待门禁 + 页面验收 |
| 2 | Standards H2 | 弃用「`git diff --check` + 只读探针」作完成证据；fix plan「完成记录」改贴 `git diff --stat` 原文与逐文件摘要（`fix-plan-template.md:43` 第一类证据），探针数字降级为自验记录 |
| 3 | Standards 判断项 Duplicated Code | 删掉模块级 `copyText()`，组件内直接用项目其余 7 个 admin 组件同款 `navigator.clipboard.writeText`，消除第 8 套复制实现；7 处统一抽 helper 属范围外，按「遗留」记录 |
| 4 | Standards 判断项 Shotgun Surgery | 保留。`copyFailed` 与措辞改动分布到双语 i18n + SSOT + 测试 + 进程日志是分层的必然结果，收敛会破坏分层；当前值集中写在「当前值注记」 |
| 5 | Standards 判断项 fast-fail 张力 | 裁定：`copyExample` 用 `.then(onFulfilled, onRejected)` 表达 Clipboard API 的两种结果，无 `try/catch`、无第二条复制路径、不伪造成功；返回 boolean 的旧写法随 `execCommand` 一并删除 |
| 6 | Standards 判断项 Mysterious Name | 抑制。`envelopeLegacy` / `legacyEnvelopeNote` 是内部键名，与项目 `legacy envelope` 形状术语一致；用户可见值已改「三字段信封」，按「验收反馈返工记录 → 根因」的口径保留内部枚举 |
| 7 | Spec (a)1 | 测试新增 2 个 `it()`：待复制 curl 文本拼回单行仍是完整命令（29 端点逐条）、成功 / 失败 toast 与按钮状态三条反馈齐备且 Promise 不被 `void` 丢弃；`it()` 27 → **29** |
| 8 | Spec (a)2 | 新增「当前值注记」表，列出 45 / 45 / 29 / 0 / 1 / 8 / 🔧 共 7 项当前值与历史段出处；带日期的历史段数字不追溯改写 |
| 9 | Spec (a)3 | §10 B1 描述由「复用 `navigator.clipboard.writeText` + toast」同步为当前实现，并补 2 轮返工说明 |
| 10 | Spec (a)4 | 「遗留与范围边界」的「7 处」更正为**复审当时 8 个、修复后 9 个**调用点，补 `src/scripts/front-site.ts:20` 与 `:19` 的区分；本组件改回标准 API 后全仓多 1 个调用点 |
| 11 | Spec (b)5 | `copyFailed` + 失败 toast 保留并补理由：用户诉求是「点击必须有反馈」，失败分支的可见性属于该诉求的组成部分；已写入 fix plan 改动清单，非隐蔽扩张 |
| 12 | Spec (b)6 | 无需改动：无 `try/catch`、无 fallback、去 `void` 与 plan 字面一致 |
| 13 | Spec (c)7 | **核心修复**：删 `document.execCommand("copy")` 与模块级 `copyText()`；改标准 Clipboard API 单一路径，`typeof navigator.clipboard?.writeText !== "function"` 时直接失败 toast，写入被拒由 rejection 分支失败 toast，成功才置 `copied` + 成功 toast。废弃 API 静默失败与抛异常残留 textarea 两条缺陷均消除 |
| 14 | Spec (c)8 | 同 #1 / #2 |
| 15 | Spec (c)9 | 文案断言扩充：中文加「老版 / 过时 / 已退役」、英文加 `obsolete / old version / retired`、补组件源码渲染文案扫描与 `legacy envelope` 检查 |

### 当前实现（量化）

- 复制：`ApiExplorerApp.tsx` 内 `copyExample` 同步函数；`navigator.clipboard.writeText` **1** 处、`showToast(` **3** 处（1 成功 + 2 失败）、`setCopied(true)` **1** 处、`void copyExample` **0** 处、`execCommand` **0** 处、`copyText(` **0** 处；`onClick={copyExample}` 不包 `void`。
- 反馈路径 **3 条**：API 缺失 → 失败 toast；写入被拒 → 失败 toast；fulfilled → 图标 / 文案切 `copied` + 成功 toast（1600 ms 复位）。
- i18n：`explorerDetail` 双语各 **45** 个叶子键（44 + `copyFailed`），组件字面量 `t()` **45** 处，集合完全一致；可见值无「旧版 / Legacy envelope」。
- 测试：**29** 个 `it()`（原 27 + 复制内容 1 + 反馈路径 1）；文案断言覆盖双语禁用词与组件源码。
- 进程日志：bugsList 2 行 🔧 修复中，各关联独立 fix plan；`featureList.md` 两行 ✅ 已完成不变。
- 全仓 `document.execCommand` 调用 **0**；`navigator.clipboard.writeText` 调用 **9**（7 admin + 1 前台 + 本组件），复审当时为 8。

### 证据

- `git diff --check` exit 0（3 条 LF→CRLF warning，非错误）。
- `git diff --stat`（已跟踪文件）：5 files / 115+ / 8-，原文见 fix plan「完成记录」。
- 只读探针 `.agent-tmp/api-explorer-review4-probe.mjs` 共 **64 项**：第 1 轮 **59 PASS / 5 FAIL** —— A3 `showToast` 实为 3 处（1 成功 + 2 失败）、G2 本组件改回标准 API 后全仓调用点由 8 变 9，这两项据实测同步了测试断言与本文档数字；D2 判据漏计 1 条注释（实际 3 行 `exampleNote` + 1 条注释 = 4 处）、E7 判据把修复表里引用的旧文案当成正文、E11 占位符未回填。第 2 轮 **62 PASS / 2 FAIL**（E8 字符串不匹配、E11 占位符）。第 3 轮 **64 PASS / 0 FAIL**。探针只作自验，不作完成证据；跑完删除。

### 遗留

- 门禁未跑（待用户手动触发 `.microfeed-gate-subset`）；测试只写不跑；页面实际复制效果待用户人工验收；未 commit / push / 建分支。
- 7 个 admin 组件的同类复制写法未改（范围外，需另行确认）。
- Standards 判断项 4 / 6 按修复表理由保留。

## 第 3 轮返工记录（2026-11-15，用户实测点击仍失败）

### 现象（用户原文）

> 复制请求示例 点击，错误提示，复制失败，请选中示例文本后手动复制

引号内文字是当时 `zh-CN.ts:557` 的 `copyFailed` 值。它出现说明 `copyExample` 走进失败分支，即 `typeof navigator.clipboard?.writeText !== "function"` 或 `writeText` 的 Promise reject，两条都指向**该访问环境下 Clipboard API 不可用**。

### 根因（量化）

| 判断项 | 依据 |
| --- | --- |
| toast 挂载正常 | `AdminShell.astro:209` 的 `client:load` 挂载 `Toaster`；用户看到了 `copyFailed` 这条 error toast |
| Promise 未被吞 | 第 4 次复审已删 `void`，改用 `.then(onFulfilled, onRejected)`；rejection 分支正是这条 toast 的来源 |
| Clipboard API 在此环境不可用 | Clipboard API 由 secure context 提供。HTTP 且非 localhost 的站点上 `navigator.clipboard` 为 undefined；跨域 iframe 未获 `clipboard-write` 权限时 `writeText` reject。用户环境命中其中一条 |
| 第 4 次复审 Spec (c)7 的结论与实测冲突 | 该 finding 依据「`execCommand` 属废弃 API、可能静默失败」的理论风险要求改回标准 Clipboard API。用户实测证明标准 API 在此环境 100% 走失败分支，本轮以实测为准 |

### 改动清单（7 个文件）

| 文件 | 改动 |
| --- | --- |
| `src/components/admin/api/ApiExplorerApp.tsx` | 加 `useRef<HTMLPreElement>` 与 `ref={curlRef}`；`copyExample` 改为「`createRange` + `selectNodeContents` + `addRange` 选中页面示例块 → `document.execCommand("copy")` → 成功置 `copied` + success toast / 拒绝显示 `copyFailed` warning toast」；删 `navigator.clipboard.writeText` 与 `.then`；`selectLeaf` 切端点时清选区；`showToast(` 3 → **2** 处 |
| `src/shared/i18n/en.ts` / `zh-CN.ts` | `copyFailed` 值改为「已选中 + Ctrl / Cmd + C」指引（双语各 1 行，键数不变，仍 **45 = 45**） |
| `tests/unit/components/api-explorer-catalog.test.ts` | 反馈断言改判当前实现：选区先于复制建立、`execCommand("copy")` 1 处、`showToast(` 2 处、`copyFailed` 双语含「已选中 / selected」、组件不含 `navigator.clipboard.writeText` / `void copyExample` / `copyText(` / `createElement("textarea")`；`it()` 仍 **29** |
| `docs/plan/2026-11-15-fix-api-explorer-envelope-wording-and-copy.md` | 追加「第 3 轮返工」节，同步当前值与遗留 |
| `docs/bugs/bugsList.md` | 复制按钮行补第 3 轮现象与证据，状态仍 **🔧 修复中** |
| 本文 | 「当前值注记」表 7 行改当前值、§10 B1 描述与 3 轮返工说明、追加本节 |

### 这一版如何消掉复审的两条具体缺陷

1. **残留 textarea / 零反馈**：选区建立在页面已有的 `<pre>` 上，不创建临时节点，无 `area.remove()` 遗漏。选区在 `execCommand` 之前建立且不被清除，即使复制命令抛异常，示例文本已高亮可见，用户可直接按 Ctrl / Cmd + C。
2. **静默失败被标成「已复制」**：`execCommand` 返回 `false` 时走 `copyFailed` warning，不置 `copied`、不显示成功。返回 `true` 却未写入的情况在页面内无法检测（读剪贴板需要更高权限），保留的选区提供可执行路径；失败文案不再要求用户自己选中示例。

### fast-fail 口径

单一复制路径，无 `try/catch`、无第二条复制路径、无 fallback。`execCommand` 返回 boolean 属 DOM API 契约，不构成异常捕获；`block === null` 与 `selection === null` 就地 `throw`，不做降级。`copyFailed` 由 error 改为 warning，因为选区已由按钮建立，用户仍有一条可执行路径。

### 证据（2026-11-15 只读自验）

- `git diff --check` exit 0；`git diff --stat` 仍 **5 files / 115+ / 8-**（i18n 只改值不改行数；组件 / 测试 / 两个 plan 为未跟踪文件，不计入 `git diff`）。
- 源码实测：`navigator.clipboard.writeText` 调用点全仓 **8**（7 个 admin 组件 + `src/scripts/front-site.ts:20`；`:19` 是存在性判断，本组件 `:161` 是注释），本组件 **0**；`document.execCommand` 全仓 **1**；组件 `showToast(` **2**；测试 `it()` **29**；组件 `t()` **45**，双语 `explorerDetail` 各 **45** 键。
- 字节数（本轮改动后）：`ApiExplorerApp.tsx` **14592**、`api-explorer-catalog.test.ts` **24293**、`en.ts` **187834**、`zh-CN.ts` **179869**。
- 只读探针 `.agent-tmp/api-explorer-round3-probe.mjs` 共 **53 项**：第 1 轮 **52 PASS / 1 FAIL**（B6 判据只统计 6 空格层级的键、漏掉嵌套叶子键，属探针判据错误）；修判据后第 2 轮 **53 PASS / 0 FAIL**。探针只作自验，不作完成证据；跑完删除。

### 遗留

- 门禁待用户手动触发 `.microfeed-gate-subset`；测试只写不跑；页面实际复制效果待用户人工验收；未 commit / push / 建分支。
- 7 个 admin 组件仍用 `navigator.clipboard.writeText`，同一访问环境下会有相同现象（范围外，需另行确认）。
