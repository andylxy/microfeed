import {PERMISSION_CODES, type PermissionCode} from "./Constants";

/**
 * App 相关功能 API 的展示目录（SSOT）。
 *
 * 收录 `/api/AppBookRequest/*`（25）与 `/api/app/*`（4）共 29 个端点。这两组
 * 都是 App 内部通道，未登记进 `src/shared/OpenApiDocument.ts` 的 `OPENAPI_DOCUMENT`
 * （`src/pages/api/app/version.ts` 文件头对此有逐条说明），因此目录数据独立
 * 维护，不复用 OpenAPI 生成产物。
 *
 * 鉴权形态分三类真源见 `src/middleware.ts` 与 `src/server/api/access.ts`：
 * `login-credential` 走网关凭证门，`public` 由 `isIntegrationApiPath` 判否后
 * 匿名放行，`self` 同样网关匿名但由 handler 内 `requireAppUser` 自验令牌。
 * 权限码逐端点分发见 `src/server/api/api-permissions.ts`。
 *
 * 请求参数与响应示例的字段名来自各 handler 与其 helper（`app-auth.ts`、
 * `app-account-binding.ts`、`app-third-party.ts`、`email-register/form.ts`、
 * `bind-email/guard.ts`），逐项口径见 `docs/plan/2026-11-14-api-explorer-usage-examples.md`。
 *
 * 本文件位于中立层，只承载纯数据：不引 client 组件类型、不引 React、不引
 * i18n 运行时。`AdminTreeGroup[]` 的组装由 `ApiExplorerApp` 在 client 层完成。
 */

export type ApiExplorerCategoryId =
  | "navigation"
  | "content"
  | "account"
  | "version"
  | "permission";

export type ApiExplorerAuth = "login-credential" | "public" | "self";

export type ApiExplorerParamLocation = "query" | "body" | "header";
export type ApiExplorerParamRequirement = "yes" | "no" | "conditional";

/** 参数说明行；`required` 三态区分必填 / 可选 / 条件必填与二选一。 */
export interface ApiExplorerParam {
  in: ApiExplorerParamLocation;
  name: string;
  required: ApiExplorerParamRequirement;
  example: string;
  note: string;
}

/** 响应示例统一用结构化对象承载，展示层只做 `JSON.stringify` 格式化。 */
export type ApiExplorerResponseExample = Record<string, unknown>;

export interface ApiExplorerEndpoint {
  /** 仅 app/version、app/announcements 暴露 `export const HEAD = GET`。 */
  headAlias?: boolean;
  id: string;
  method: "GET" | "POST";
  path: string;
  summary: string;
  sourceFile: string;
  categoryId: ApiExplorerCategoryId;
  auth: ApiExplorerAuth;
  /** 仅 `auth === "login-credential"` 有值；数组 = 双码任一门。 */
  permissionCode?: PermissionCode | readonly PermissionCode[];
  /**
   * `legacy` 仅指 `{code, data, msg}` 三字段形状（沿自 `src/server/tcm/envelope.ts`
   * 的旧 .NET 包装），用于区分 `/api/app/*` 的纯 JSON；不代表端点已退役，
   * 目录里的 29 个端点均为当前在用接口。展示文案统一说「三字段信封」。
   */
  envelope: "legacy" | "plain";
  /** 端点特有的参数；通用鉴权头由 `apiExplorerParameters()` 按 auth / method / path 派生。 */
  params?: ApiExplorerParam[];
  /** 成功响应示例对象，字段来自真源；29 个端点全部有值。 */
  responseExample: ApiExplorerResponseExample;
  /** 缺参错误响应示例；仅 3 个内容 GET 有值，为纯 JSON 400、不使用三字段信封。 */
  errorExample?: ApiExplorerResponseExample;
  /** 示例补充说明：错误响应、条件必填触发条件、二选一等。 */
  exampleNote?: string;
}

export const API_EXPLORER_CATEGORY_IDS = [
  "navigation",
  "content",
  "account",
  "version",
  "permission",
] as const satisfies readonly ApiExplorerCategoryId[];

/** 内容端点命名空间前缀；版本门与配额只作用于这个前缀（ADR-0020）。 */
export const APP_BOOK_REQUEST_PATH_PREFIX = "/api/AppBookRequest/";

/** curl 示例里的站点占位符；真实域名由使用者替换。 */
export const API_EXPLORER_ORIGIN_PLACEHOLDER = "https://<your-site>";
export const API_EXPLORER_TOKEN_PLACEHOLDER = "<mflc_token>";

const APP_BOOK = "src/pages/api/AppBookRequest";
const APP = "src/pages/api/app";
const APP_VERSION_PATH = "/api/app/version";

function appBookPath(route: string): string {
  return `${APP_BOOK_REQUEST_PATH_PREFIX}${route}`;
}
function appBookSource(route: string): string {
  return `${APP_BOOK}/${route}.ts`;
}

/** 三种位置共用一份构造逻辑；`in` 由调用点显式传入，避免三份同形 helper。 */
function param(
  location: ApiExplorerParamLocation,
  name: string,
  required: ApiExplorerParamRequirement,
  example: string,
  note: string,
): ApiExplorerParam {
  return {in: location, name, required, example, note};
}

/** `appEnvelope` 形状（`src/server/tcm/envelope.ts:11-12`）：code 恒 200，data 为对象/数组表示成功。 */
function legacyEnvelope(data: unknown): ApiExplorerResponseExample {
  return {code: 200, data, msg: "请求成功"};
}
function emptyLegacy(): ApiExplorerResponseExample {
  return legacyEnvelope({});
}
function loginPayload(): ApiExplorerResponseExample {
  return legacyEnvelope({
    Token: "mflc_…",
    Account: "<account>",
    Email: "",
    Name: "",
    Img: "",
    UserName: "<account>",
    EmailUsable: null,
    DefaultModule: null,
    ModuleList: null,
  });
}

interface EndpointOptions {
  headAlias?: boolean;
  params?: ApiExplorerParam[];
  responseExample?: ApiExplorerResponseExample;
  errorExample?: ApiExplorerResponseExample;
  exampleNote?: string;
}

/** 内容端点共用：网关凭证门 + 三字段信封，仅权限码、参数与示例不同。 */
function contentEndpoint(
  route: string,
  summary: string,
  permissionCode: PermissionCode,
  options: EndpointOptions = {},
): ApiExplorerEndpoint {
  return {
    auth: "login-credential",
    categoryId: "content",
    envelope: "legacy",
    id: `appbook-${route.toLowerCase()}`,
    method: "GET",
    path: appBookPath(route),
    permissionCode,
    ...options,
    responseExample: options.responseExample ?? emptyLegacy(),
    sourceFile: appBookSource(route),
    summary,
  };
}

/** pre-auth / 配置类匿名端点：网关不校验凭证，返回三字段信封。 */
function anonymousEndpoint(
  route: string,
  method: "GET" | "POST",
  summary: string,
  categoryId: ApiExplorerCategoryId,
  options: EndpointOptions = {},
): ApiExplorerEndpoint {
  return {
    auth: "public",
    categoryId,
    envelope: "legacy",
    id: `appbook-${route.toLowerCase()}`,
    method,
    path: appBookPath(route),
    ...options,
    responseExample: options.responseExample ?? emptyLegacy(),
    sourceFile: appBookSource(route),
    summary,
  };
}

/** 已登录态端点：网关匿名，handler 内 `requireAppUser` 自验 `mflc_` 令牌。 */
function selfEndpoint(
  route: string,
  method: "GET" | "POST",
  summary: string,
  options: EndpointOptions = {},
): ApiExplorerEndpoint {
  return {
    auth: "self",
    categoryId: "account",
    envelope: "legacy",
    id: `appbook-${route.toLowerCase()}`,
    method,
    path: appBookPath(route),
    ...options,
    responseExample: options.responseExample ?? emptyLegacy(),
    sourceFile: appBookSource(route),
    summary,
  };
}

/** `/api/app/*` 能力端点：网关凭证门 + 纯 JSON 信封。 */
function appEndpoint(
  route: string,
  summary: string,
  categoryId: ApiExplorerCategoryId,
  permissionCode: PermissionCode | readonly PermissionCode[],
  options: EndpointOptions = {},
): ApiExplorerEndpoint {
  return {
    auth: "login-credential",
    categoryId,
    envelope: "plain",
    id: `app-${route}`,
    method: "GET",
    path: `/api/app/${route}`,
    permissionCode,
    ...options,
    responseExample: options.responseExample ?? {},
    sourceFile: `${APP}/${route}.ts`,
    summary,
  };
}

export const API_EXPLORER_ENDPOINTS: readonly ApiExplorerEndpoint[] = [
  // navigation 3
  {
    auth: "login-credential",
    categoryId: "navigation",
    envelope: "legacy",
    id: "appbook-getnav",
    method: "GET",
    path: appBookPath("GetNav"),
    permissionCode: PERMISSION_CODES.APP_NAV_READ,
    responseExample: emptyLegacy(),
    sourceFile: appBookSource("GetNav"),
    summary: "首页导航：按会员档位返回可见书籍清单（会员书仅会员可见）",
  },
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
  anonymousEndpoint("getAboutInfo", "GET", "App 关于页内容", "navigation"),

  // content 6
  contentEndpoint("GetBookChapter", "指定书籍的卷章目录（按会员档位过滤）", PERMISSION_CODES.APP_CHAPTER_READ, {
    errorExample: {error: "missing bookId"},
    exampleNote: "缺参返回纯 JSON 400 {\"error\":\"missing bookId\"}；bookId 含 / ? # : 等字符返回 400 {\"error\":\"invalid bookId\"}。错误响应不使用三字段信封。",
    params: [
      param("query", "bookId", "yes", "<bookId>", "书籍 ID（`GetBookChapter.ts:24`）；缺失或含非法字符返回 400"),
    ],
  }),
  contentEndpoint("GetChapterContent", "单卷正文（含注释标记）", PERMISSION_CODES.APP_CONTENT_READ, {
    errorExample: {error: "missing chapterId"},
    exampleNote: "chapterId 与 signatureId 二选一；示例同时列出两个占位符，实际调用任选一个。二者皆缺返回纯 JSON 400，不使用三字段信封。",
    params: [
      param("query", "chapterId", "conditional", "<chapterId>", "与 signatureId 二选一（`GetChapterContent.ts:24`）"),
      param("query", "signatureId", "conditional", "<signatureId>", "与 chapterId 二选一，App 按此缓存正文（`GetChapterContent.ts:25`）"),
    ],
  }),
  contentEndpoint("GetBookIdFang", "指定书籍关联的方剂索引", PERMISSION_CODES.APP_FANG_READ, {
    errorExample: {error: "missing bookId"},
    exampleNote: "缺参返回纯 JSON 400 {\"error\":\"missing bookId\"}，错误响应不使用三字段信封。",
    params: [
      param("query", "bookId", "yes", "<bookId>", "书籍 ID（`GetBookIdFang.ts:15`）；缺失返回 400"),
    ],
  }),
  contentEndpoint("GetAllZhongYao", "全部中药条目", PERMISSION_CODES.APP_ZHONGYAO_READ),
  contentEndpoint("GetAliaZhongYao", "中药别名映射", PERMISSION_CODES.APP_ZHONGYAO_READ),
  contentEndpoint("GetAllMingCi", "全部名词解释数据", PERMISSION_CODES.APP_MINGCI_VIEW, {
    exampleNote: "无名词解释权限时 fail-closed 返回空数组 `data: []`（`GetAllMingCi.ts:28`），仍为 HTTP 200。",
    responseExample: legacyEnvelope([]),
  }),

  // account 16 = 11 public + 5 self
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
  anonymousEndpoint("thirdPartyLogin", "POST", "第三方登录换票（openid/accessToken 换本应用凭证）", "account", {
    exampleNote: "成功时 data 与 login 相同的登录票据对象（Token / Account / Email / Name / Img / UserName / EmailUsable / DefaultModule / ModuleList）。",
    params: [
      param("body", "platform", "yes", "qq", "第三方平台，当前仅 qq（`app-third-party.ts:362-364`）"),
      param("body", "openid", "yes", "<openid>", "第三方 openid（`app-third-party.ts:366`）"),
      param("body", "accessToken", "yes", "<access_token>", "第三方访问令牌（`app-third-party.ts:367`）"),
    ],
    responseExample: loginPayload(),
  }),
  anonymousEndpoint("getPicCaptcha", "GET", "图形验证码（注册/找回密码防刷）", "account", {
    responseExample: legacyEnvelope({
      ValidCodeBase64: "<png_base64>",
      ValidCodeReqNo: "<reqNo>",
      IsCode: true,
    }),
  }),
  anonymousEndpoint("getLoginMethods", "GET", "可用的登录方式配置", "account", {
    responseExample: legacyEnvelope({
      loginEnabled: true,
      accountPasswordEnabled: true,
      smsEnabled: false,
      wechatEnabled: false,
      qqEnabled: false,
      captchaEnabled: true,
      emailRegisterEnabled: true,
      smsRegisterEnabled: false,
      updatedAtMs: 0,
    }),
  }),
  anonymousEndpoint("emailCodeGet", "POST", "邮箱注册：发送验证码", "account", {
    exampleNote: "purpose 缺省 register，白名单只认 register；传其它值返回「参数不正确」（`emailCodeGet.ts:94`）。",
    params: [
      param("body", "email", "yes", "user@example.com", "邮箱（`emailCodeGet.ts:85`，`form.ts:25-26`）"),
      param("body", "purpose", "no", "register", "验证码用途（`emailCodeGet.ts:89`，`form.ts:30-31`）；缺省 register"),
    ],
  }),
  anonymousEndpoint("emailCodeCheckout", "POST", "邮箱注册：校验验证码", "account", {
    params: [
      param("body", "email", "yes", "user@example.com", "邮箱（`emailCodeCheckout.ts:35`）"),
      param("body", "code", "yes", "<otp_code>", "邮件验证码（`emailCodeCheckout.ts:40`）"),
      param("body", "purpose", "no", "register", "验证码用途（`emailCodeCheckout.ts:48`）；缺省 register"),
    ],
    responseExample: legacyEnvelope({ok: true}),
  }),
  anonymousEndpoint("emailRegister", "POST", "邮箱注册：创建账号", "account", {
    params: [
      param("body", "email", "yes", "user@example.com", "邮箱（`emailRegister.ts:45`）"),
      param("body", "code", "yes", "<otp_code>", "邮件验证码（`emailRegister.ts:49`）"),
      param("body", "password", "yes", "<new_password>", "口令（`emailRegister.ts:50`）；至少 6 位"),
    ],
  }),
  anonymousEndpoint("checkEmailRegistered", "POST", "邮箱注册：失焦检查邮箱是否已注册", "account", {
    params: [
      param("body", "email", "yes", "user@example.com", "邮箱（`checkEmailRegistered.ts:43`）"),
    ],
  }),
  anonymousEndpoint("emailPwdResetSend", "POST", "找回密码：发送验证码", "account", {
    exampleNote: "verificationCode 与 uuid 在 captchaEnabled 时必填（`emailPwdResetSend.ts:73`）。",
    params: [
      param("body", "email", "yes", "user@example.com", "邮箱（`emailPwdResetSend.ts:67`）"),
      param("body", "verificationCode", "conditional", "<captcha_code>", "图形验证码（`emailPwdResetSend.ts:74`）"),
      param("body", "uuid", "conditional", "<ValidCodeReqNo>", "验证码请求号（`emailPwdResetSend.ts:75`）"),
    ],
  }),
  anonymousEndpoint("emailPwdResetCheckout", "POST", "找回密码：校验验证码", "account", {
    params: [
      param("body", "email", "yes", "user@example.com", "邮箱（`emailPwdResetCheckout.ts:34`）"),
      param("body", "code", "yes", "<otp_code>", "邮件验证码（`emailPwdResetCheckout.ts:39`）"),
    ],
    responseExample: legacyEnvelope({ok: true}),
  }),
  anonymousEndpoint("emailPwdResetCommit", "POST", "找回密码：提交新密码", "account", {
    params: [
      param("body", "email", "yes", "user@example.com", "邮箱（`emailPwdResetCommit.ts:60`）"),
      param("body", "code", "yes", "<otp_code>", "邮件验证码（`emailPwdResetCommit.ts:65`）"),
      param("body", "password", "yes", "<new_password>", "新口令（`emailPwdResetCommit.ts:70`）；6–128 位且含数字"),
    ],
  }),
  selfEndpoint("getAccountBindings", "GET", "查询当前账号的第三方绑定", {
    responseExample: legacyEnvelope({
      Bindings: [],
      EmailUsable: null,
      HasPassword: 1,
      QqBound: 0,
    }),
  }),
  selfEndpoint("bindAccount", "POST", "绑定已有账号", {
    exampleNote: "成功时 data 与 login 相同的登录票据对象。",
    params: [
      param("body", "email", "yes", "user@example.com", "目标账号邮箱（`app-account-binding.ts:137`）"),
      param("body", "password", "yes", "<password>", "目标账号口令（`app-account-binding.ts:138`）"),
    ],
    responseExample: loginPayload(),
  }),
  selfEndpoint("bindEmailSend", "POST", "补充邮箱：发送验证码", {
    exampleNote: "再认证二选一：传 password，或同时传 openid + accessToken；示例同时列出，实际调用任选一组（bind-email/guard.ts:85,108-109）。",
    params: [
      param("body", "email", "yes", "user@example.com", "待绑定邮箱（`bindEmailSend.ts:60`）"),
      param("body", "password", "conditional", "<password>", "口令再认证（`guard.ts:85`）；与 openid 组二选一"),
      param("body", "openid", "conditional", "<openid>", "第三方再认证（`guard.ts:108`）；与 password 二选一"),
      param("body", "accessToken", "conditional", "<access_token>", "第三方再认证（`guard.ts:109`）；与 openid 同组"),
    ],
  }),
  selfEndpoint("bindEmailCommit", "POST", "补充邮箱：提交绑定", {
    exampleNote: "再认证二选一：password 或 openid + accessToken（bind-email/guard.ts:85,108-109）。",
    params: [
      param("body", "email", "yes", "user@example.com", "待绑定邮箱（`bindEmailCommit.ts:67`）"),
      param("body", "code", "yes", "<otp_code>", "邮件验证码（`bindEmailCommit.ts:79`）"),
      param("body", "password", "conditional", "<password>", "口令再认证；与 openid 组二选一"),
      param("body", "openid", "conditional", "<openid>", "第三方再认证；与 password 二选一"),
      param("body", "accessToken", "conditional", "<access_token>", "第三方再认证；与 openid 同组"),
    ],
    responseExample: legacyEnvelope({email: "user@example.com"}),
  }),
  selfEndpoint("unbindAccount", "POST", "解绑第三方账号", {
    params: [
      param("body", "provider", "yes", "qq", "第三方平台（`app-account-binding.ts:216-217`）；当前仅 qq"),
    ],
    responseExample: legacyEnvelope({QqBound: 0}),
  }),

  // version 2
  // `app/version` 不受版本门约束（guard.ts:69-72）：`app-version` 头只用来算
  // `force`，缺头时按「低于地板」处理、仍返回 200。
  appEndpoint("version", "App 升级描述符（force / 最新版本 / 下载地址）；app-version 头可选，缺失时按旧客户端处理", "version", PERMISSION_CODES.APP_VERSION_READ, {
    exampleNote: "app-version 可选，缺头按旧客户端计算 force 且仍返回 200，不触发 426；本端点另支持 HEAD（`version.ts:129`）。X-Device-Id 可选，用于按设备解析版本地板。",
    headAlias: true,
    params: [
      param("header", "X-Device-Id", "no", "<device>", "设备标识（`rbac/resolve.ts:173`）；可选，用于按设备解析版本地板"),
    ],
    responseExample: {
      downloadUrl: "<download_url>",
      force: false,
      latestVersionCode: 0,
      latestVersionName: "1.0.0",
      md5: "<md5>",
      minVersionCode: 0,
      updateLog: "<update_log>",
    },
  }),
  appEndpoint("announcements", "运营公告列表", "version", PERMISSION_CODES.APP_ANNOUNCEMENT_READ, {
    headAlias: true,
    responseExample: {announcements: []},
  }),

  // permission 2
  appEndpoint("search-permission", "查询当前账号的全局/书本搜索权限", "permission", [
    PERMISSION_CODES.APP_SEARCH_GLOBAL,
    PERMISSION_CODES.APP_SEARCH_BOOK,
  ], {
    responseExample: {global: true, book: false},
  }),
  appEndpoint("mingci-permission", "查询当前账号的名词解释查看权限", "permission", PERMISSION_CODES.APP_MINGCI_VIEW, {
    responseExample: {allowed: true},
  }),
];

/** 把单码 / 双码任一归一化为数组，供详情面板与目录自检共用。 */
export function apiExplorerPermissionCodes(endpoint: ApiExplorerEndpoint): PermissionCode[] {
  const {permissionCode} = endpoint;
  if (permissionCode === undefined) return [];
  return typeof permissionCode === "string" ? [permissionCode] : [...permissionCode];
}

/** 目录恒非空：返回首个端点作为详情面板的默认选中项，空目录直接报错。 */
export function defaultApiExplorerEndpoint(): ApiExplorerEndpoint {
  const [first] = API_EXPLORER_ENDPOINTS;
  if (first === undefined) throw new Error("API Explorer 目录为空");
  return first;
}

/**
 * 版本门只作用于网关凭证门覆盖的内容端点（8 个）：`/api/app/*` 与匿名端点
 * 不经过 `requireAppVersion`。判据用前缀 + auth，避免漏掉 navigation 分类的
 * GetNav / GetTipsStyleConfig，也避免误标 getAboutInfo。
 */
export function hasApiExplorerVersionGate(endpoint: ApiExplorerEndpoint): boolean {
  return endpoint.auth === "login-credential" &&
    endpoint.path.startsWith(APP_BOOK_REQUEST_PATH_PREFIX);
}

/**
 * 参数说明表的完整行：端点特有参数 + 按鉴权 / 方法 / 路径派生的通用请求头。
 * 派生规则真源：`credential-bearer.ts:83-86`（Authorization）、
 * `guard.ts:108-115`（内容端点 app-version 条件必填）、
 * `version.ts:110-114`（app/version 的 app-version 可选）。
 */
export function apiExplorerParameters(endpoint: ApiExplorerEndpoint): ApiExplorerParam[] {
  const derived: ApiExplorerParam[] = [];
  if (endpoint.auth === "login-credential" || endpoint.auth === "self") {
    derived.push(param(
      "header",
      "Authorization",
      "yes",
      `Bearer ${API_EXPLORER_TOKEN_PLACEHOLDER}`,
      "mflc_ 登录凭证只走 Authorization 头，无 cookie 通道（credential-bearer.ts:83-86）",
    ));
  }
  if (endpoint.method === "POST") {
    derived.push(param("header", "Content-Type", "yes", "application/json", "请求体为 JSON（各 POST 端点 readJsonBody / request.json）"));
  }
  if (hasApiExplorerVersionGate(endpoint)) {
    derived.push(param("header", "app-version", "conditional", "1", "版本门：已配置地板且客户端低于地板时必填，缺失返回 426（guard.ts:108-115）"));
  } else if (endpoint.path === APP_VERSION_PATH) {
    derived.push(param("header", "app-version", "no", "1", "可选；只用于计算 force，缺头按旧客户端处理且仍返回 200（version.ts:110-114）"));
  }
  return [...(endpoint.params ?? []), ...derived];
}

/**
 * 由目录数据派生一段可直接复制的 curl。29 个端点共用同一段拼装逻辑，
 * 示例值里的 `<...>` 占位符由使用者替换。
 */
export function buildApiExplorerCurl(endpoint: ApiExplorerEndpoint): string {
  const params = apiExplorerParameters(endpoint);
  const queryParams = params.filter((entry) => entry.in === "query");
  const bodyParams = params.filter((entry) => entry.in === "body");
  const headerParams = params.filter((entry) => entry.in === "header");
  const queryString = queryParams.length > 0
    ? `?${queryParams.map((entry) => `${entry.name}=${entry.example}`).join("&")}`
    : "";
  const lines = [
    `curl -X ${endpoint.method} "${API_EXPLORER_ORIGIN_PLACEHOLDER}${endpoint.path}${queryString}"`,
    ...headerParams.map((entry) => `  -H "${entry.name}: ${entry.example}"`),
  ];
  if (bodyParams.length > 0) {
    const payload = Object.fromEntries(bodyParams.map(({name, example}) => [name, example]));
    lines.push(`  -d '${JSON.stringify(payload)}'`);
  }
  return lines.join(" \\\n");
}

/** 中立分组视图：不含 React/组件类型，由 client 层映射成 `AdminTreeGroup[]`。 */
export interface ApiExplorerGroupView {
  key: ApiExplorerCategoryId;
  endpoints: readonly ApiExplorerEndpoint[];
}

/** 按 `API_EXPLORER_CATEGORY_IDS` 顺序分组，保证左栏顺序稳定。 */
export function buildApiExplorerGroups(): ApiExplorerGroupView[] {
  return API_EXPLORER_CATEGORY_IDS.map((categoryId) => ({
    key: categoryId,
    endpoints: API_EXPLORER_ENDPOINTS.filter(
      (endpoint) => endpoint.categoryId === categoryId,
    ),
  }));
}
