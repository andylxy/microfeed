/**
 * API Explorer 目录的量化自检：把展示数据与真实路由注册表、路由源文件导出、
 * 参数取参语句、网关与版本门判定口径、权限码真源、双语键逐项核对。
 *
 * 目录是 SSOT，端点会随 App 演进而增删；这里的期望值全部取自
 * `src/server/api/access.ts`、`src/shared/Constants.ts`、`src/shared/i18n` 的
 * `flatten()`、各路由与参数解析 helper 源文件，不在测试里复述目录自身的计数。
 * 目录漂移时测试立刻失败。
 */

import {describe, expect, it} from "vitest";

import {existsSync, readFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {
  APP_BOOK_REQUEST_ANONYMOUS_ROUTES,
  APP_BOOK_REQUEST_CONTENT_SUFFIXES,
  APP_BOOK_REQUEST_ROUTES,
} from "@/server/api/access";
import {PERMISSION_CODES} from "@/shared/Constants";
import {flatten} from "@/shared/i18n";
import {en} from "@/shared/i18n/en";
import {zhCN} from "@/shared/i18n/zh-CN";
import {
  API_EXPLORER_CATEGORY_IDS,
  API_EXPLORER_ENDPOINTS,
  APP_BOOK_REQUEST_PATH_PREFIX,
  apiExplorerParameters,
  apiExplorerPermissionCodes,
  buildApiExplorerCurl,
  buildApiExplorerGroups,
  defaultApiExplorerEndpoint,
  hasApiExplorerVersionGate,
  type ApiExplorerEndpoint,
} from "@/shared/ApiExplorerCatalog";

const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));
const endpoints = API_EXPLORER_ENDPOINTS as readonly ApiExplorerEndpoint[];
const EXPLORER_DETAIL_PREFIX = "api.explorerDetail.";

/** `/api/app/*` 的 4 条路由，来自 `apiPathDetails()` 的前置分支。 */
const APP_ENDPOINT_ROUTES = [
  "announcements",
  "mingci-permission",
  "search-permission",
  "version",
] as const;

/** 参数取参语句分散在 helper 里，端点文件只调用 `normalizeEmail` / `appLogin` 等封装。 */
const PARAM_SOURCE_FILES = [
  "src/server/http.ts",
  "src/server/app/email-register/form.ts",
  "src/server/app/bind-email/guard.ts",
  "src/server/tcm/app-auth.ts",
  "src/server/tcm/app-account-binding.ts",
  "src/server/tcm/app-third-party.ts",
  "src/server/rbac/resolve.ts",
] as const;
const PARAM_SOURCE_TEXT = PARAM_SOURCE_FILES
  .map((file) => readFileSync(path.join(repositoryRoot, file), "utf8"))
  .join("\n");

/** 网关凭证门、版本门与缺参 400 的判定口径真源；派生头规则须与之一致。 */
const GATEWAY_SOURCE_FILES = [
  "src/middleware.ts",
  "src/server/rbac/guard.ts",
  "src/server/api/credential-bearer.ts",
] as const;
function gatewaySource(file: (typeof GATEWAY_SOURCE_FILES)[number]): string {
  return readFileSync(path.join(repositoryRoot, file), "utf8");
}

/** 4 个 plain 端点的字段名来自各自 handler 的返回对象。 */
const PLAIN_RESPONSE_FIELDS: Record<string, readonly string[]> = {
  "app-version": [
    "downloadUrl", "force", "latestVersionCode", "latestVersionName",
    "md5", "minVersionCode", "updateLog",
  ],
  "app-announcements": ["announcements"],
  "app-search-permission": ["global", "book"],
  "app-mingci-permission": ["allowed"],
};

function byId(id: string): ApiExplorerEndpoint {
  const found = endpoints.find((endpoint) => endpoint.id === id);
  if (!found) throw new Error(`目录缺少端点 ${id}`);
  return found;
}

function appBookRoute(endpoint: ApiExplorerEndpoint): string {
  return endpoint.path.slice(APP_BOOK_REQUEST_PATH_PREFIX.length);
}

function readSource(endpoint: ApiExplorerEndpoint): string {
  return readFileSync(path.join(repositoryRoot, endpoint.sourceFile), "utf8");
}

/** 复用 `src/shared/i18n/index.ts` 的 `flatten()`，得到完整路径键；不手写 TS 源码解析。 */
function explorerDetailKeys(translation: unknown): string[] {
  return Object.keys(flatten(translation as never))
    .filter((key) => key.startsWith(EXPLORER_DETAIL_PREFIX))
    .map((key) => key.slice(EXPLORER_DETAIL_PREFIX.length))
    .sort();
}

function integrationAppBookRoutes(): string[] {
  return [...APP_BOOK_REQUEST_CONTENT_SUFFIXES].map((suffix) =>
    suffix.slice("AppBookRequest/".length, -1),
  );
}

describe("API Explorer 目录：总量与字段", () => {
  it("端点总数 = AppBookRequest 路由表 + app/* 4 条，且 id 唯一", () => {
    expect(endpoints).toHaveLength(
      APP_BOOK_REQUEST_ROUTES.length + APP_ENDPOINT_ROUTES.length,
    );
    expect(new Set(endpoints.map(({id}) => id)).size).toBe(endpoints.length);
  });

  it("必填字段齐备，响应示例为结构化对象", () => {
    for (const endpoint of endpoints) {
      expect(endpoint.id, endpoint.id).toBeTruthy();
      expect(endpoint.path, endpoint.id).toMatch(/^\/api\//u);
      expect(endpoint.summary, endpoint.id).toBeTruthy();
      expect(typeof endpoint.responseExample, endpoint.id).toBe("object");
      expect(endpoint.responseExample, endpoint.id).not.toBeNull();
      expect(endpoint.sourceFile, endpoint.id).toMatch(/^src\/pages\/api\//u);
      expect(["GET", "POST"], endpoint.id).toContain(endpoint.method);
      expect(["legacy", "plain"], endpoint.id).toContain(endpoint.envelope);
      expect(["login-credential", "public", "self"], endpoint.id).toContain(endpoint.auth);
      expect(API_EXPLORER_CATEGORY_IDS, endpoint.id).toContain(endpoint.categoryId);
    }
  });

  it("每条 method 与源文件的 APIRoute 导出行一致", () => {
    for (const endpoint of endpoints) {
      const source = readSource(endpoint);
      const otherMethod = endpoint.method === "GET" ? "POST" : "GET";
      expect(source, endpoint.id).toContain(`export const ${endpoint.method}`);
      expect(source, endpoint.id).not.toContain(`export const ${otherMethod}`);
    }
  });

  it("headAlias 与源文件的 `export const HEAD = GET` 一致", () => {
    for (const endpoint of endpoints) {
      expect(readSource(endpoint).includes("export const HEAD = GET"), endpoint.id)
        .toBe(endpoint.headAlias === true);
    }
  });

  it("响应信封与路径命名空间一致", () => {
    for (const endpoint of endpoints) {
      expect(endpoint.envelope, endpoint.id).toBe(
        endpoint.path.startsWith(APP_BOOK_REQUEST_PATH_PREFIX) ? "legacy" : "plain",
      );
    }
    expect(endpoints.filter(({path}) => path.startsWith("/api/app/")))
      .toHaveLength(APP_ENDPOINT_ROUTES.length);
  });
});

describe("API Explorer 目录：与真实路由注册表一致", () => {
  it("AppBookRequest 端点的 route 集合 === APP_BOOK_REQUEST_ROUTES", () => {
    const actual = endpoints
      .filter(({path}) => path.startsWith(APP_BOOK_REQUEST_PATH_PREFIX))
      .map(appBookRoute);
    expect(actual).toHaveLength(APP_BOOK_REQUEST_ROUTES.length);
    expect(new Set(actual)).toEqual(new Set(APP_BOOK_REQUEST_ROUTES));
  });

  it("integration 与 anonymous 互斥且并集为全部 AppBookRequest 路由", () => {
    const content = integrationAppBookRoutes();
    const anonymous: readonly string[] = APP_BOOK_REQUEST_ANONYMOUS_ROUTES;
    expect(content.filter((route) => anonymous.includes(route))).toEqual([]);
    expect(new Set([...content, ...anonymous]))
      .toEqual(new Set(APP_BOOK_REQUEST_ROUTES));

    for (const route of content) {
      expect(byId(`appbook-${route.toLowerCase()}`).auth).toBe("login-credential");
    }
    for (const route of anonymous) {
      expect(["public", "self"]).toContain(byId(`appbook-${route.toLowerCase()}`).auth);
    }
  });

  it("auth 与网关 integration 划分一致", () => {
    const integration = new Set(integrationAppBookRoutes());
    for (const endpoint of endpoints) {
      const isAppBook = endpoint.path.startsWith(APP_BOOK_REQUEST_PATH_PREFIX);
      const inGateway = isAppBook ? integration.has(appBookRoute(endpoint)) : true;
      expect(endpoint.auth === "login-credential", endpoint.id).toBe(inGateway);
      if (!inGateway) {
        expect(APP_BOOK_REQUEST_ANONYMOUS_ROUTES, endpoint.id)
          .toContain(appBookRoute(endpoint));
      }
    }
    expect(endpoints.filter(({auth}) => auth === "login-credential"))
      .toHaveLength(integration.size + APP_ENDPOINT_ROUTES.length);
  });

  it("app/* 端点恰为约定集合且全为 login-credential", () => {
    const actual = endpoints
      .filter(({path}) => path.startsWith("/api/app/"))
      .map(({path}) => path.slice("/api/app/".length))
      .sort();
    expect(actual).toEqual([...APP_ENDPOINT_ROUTES]);
    expect(endpoints.filter(({path}) => path.startsWith("/api/app/"))
      .every(({auth}) => auth === "login-credential")).toBe(true);
  });

  it("每条 sourceFile 指向真实文件", () => {
    for (const endpoint of endpoints) {
      expect(existsSync(path.join(repositoryRoot, endpoint.sourceFile)), endpoint.id).toBe(true);
    }
  });
});

describe("API Explorer 目录：权限码", () => {
  it("auth === login-credential 当且仅当有 permissionCode", () => {
    const withCode = endpoints.filter(({permissionCode}) => permissionCode !== undefined);
    expect(withCode.every(({auth}) => auth === "login-credential")).toBe(true);
    expect(endpoints.filter(({auth}) => auth === "login-credential")
      .every(({permissionCode}) => permissionCode !== undefined)).toBe(true);
    expect(endpoints.filter(({auth}) => auth !== "login-credential")
      .every(({permissionCode}) => permissionCode === undefined)).toBe(true);
  });

  it("每个权限码 ∈ PERMISSION_CODES", () => {
    const values = new Set<string>(Object.values(PERMISSION_CODES));
    const codes = endpoints.flatMap(apiExplorerPermissionCodes);
    expect(codes.length).toBeGreaterThan(0);
    expect(codes.every((code) => values.has(code))).toBe(true);
  });

  it("search-permission 是长度 2 的双码任一门", () => {
    expect(byId("app-search-permission").permissionCode).toEqual([
      PERMISSION_CODES.APP_SEARCH_GLOBAL,
      PERMISSION_CODES.APP_SEARCH_BOOK,
    ]);
  });
});

describe("API Explorer 目录：参数说明与网关真源一致", () => {
  it("query 参数名在端点源文件里有 searchParams.get 取参", () => {
    const withQuery = endpoints.filter((endpoint) =>
      apiExplorerParameters(endpoint).some(({in: location}) => location === "query"));
    expect(withQuery.map(({id}) => id).sort()).toEqual([
      "appbook-getbookchapter",
      "appbook-getbookidfang",
      "appbook-getchaptercontent",
    ].sort());
    for (const endpoint of withQuery) {
      const source = readSource(endpoint);
      for (const param of apiExplorerParameters(endpoint)) {
        if (param.in === "query") {
          expect(source, `${endpoint.id}.${param.name}`)
            .toContain(`searchParams.get("${param.name}")`);
        }
      }
    }
  });

  it("每个 body 字段名在端点源文件或 helper 里有 readStringField 取参", () => {
    let checked = 0;
    for (const endpoint of endpoints) {
      const source = `${readSource(endpoint)}\n${PARAM_SOURCE_TEXT}`;
      for (const param of apiExplorerParameters(endpoint)) {
        if (param.in !== "body") continue;
        checked += 1;
        expect(source, `${endpoint.id}.${param.name}`)
          .toMatch(new RegExp(`readStringField\\([^)]*"${param.name}"`, "u"));
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("端点特有 header 名在真源文件里可核", () => {
    for (const endpoint of endpoints) {
      for (const param of endpoint.params ?? []) {
        if (param.in !== "header") continue;
        expect(`${readSource(endpoint)}\n${PARAM_SOURCE_TEXT}`, param.name)
          .toContain(param.name);
      }
    }
  });

  it("派生头与 middleware / guard / credential-bearer 的判定口径一致", () => {
    const middleware = gatewaySource("src/middleware.ts");
    const guard = gatewaySource("src/server/rbac/guard.ts");
    const bearer = gatewaySource("src/server/api/credential-bearer.ts");

    // 版本门前缀从网关真源抽取，不在测试里硬编码；口径见 guard.ts 头注释。
    const prefix = /pathname\.startsWith\("(\/api\/AppBookRequest\/)"\)/u
      .exec(middleware)?.[1];
    expect(prefix).toBe(APP_BOOK_REQUEST_PATH_PREFIX);
    expect(middleware).toContain("!isIntegrationApiPath(pathname)");
    expect(middleware).toContain("requireAppVersion");
    expect(guard).toContain("/api/AppBookRequest/*");
    expect(guard).toContain('headers.get("app-version")');
    expect(guard).toContain("426");
    expect(bearer).toContain('headers.get("authorization")');
    expect(bearer).toContain("Bearer");
    expect(bearer).toContain("LOGIN_CREDENTIAL_PREFIX");

    for (const endpoint of endpoints) {
      const names = new Set(apiExplorerParameters(endpoint).map(({name}) => name));
      expect(names.has("Authorization"), endpoint.id)
        .toBe(endpoint.auth === "login-credential" || endpoint.auth === "self");
      expect(names.has("Content-Type"), endpoint.id).toBe(endpoint.method === "POST");
      expect(names.has("app-version"), endpoint.id)
        .toBe(hasApiExplorerVersionGate(endpoint) ||
          endpoint.path === "/api/app/version");
    }
    expect(endpoints.filter(hasApiExplorerVersionGate))
      .toHaveLength(APP_BOOK_REQUEST_CONTENT_SUFFIXES.size);
    for (const endpoint of endpoints.filter(hasApiExplorerVersionGate)) {
      expect(endpoint.path.startsWith(prefix ?? ""), endpoint.id).toBe(true);
      expect(apiExplorerParameters(endpoint).find(({name}) => name === "app-version")?.required)
        .toBe("conditional");
    }
    expect(apiExplorerParameters(byId("app-version"))
      .find(({name}) => name === "app-version")?.required).toBe("no");
  });

  it("无额外参数的端点恰为 3 个 public GET", () => {
    const empty = endpoints.filter((endpoint) => apiExplorerParameters(endpoint).length === 0);
    expect(empty.every(({auth, method}) => auth === "public" && method === "GET")).toBe(true);
    expect(empty.map(({id}) => id).sort()).toEqual([
      "appbook-getaboutinfo",
      "appbook-getpiccaptcha",
      "appbook-getloginmethods",
    ].sort());
  });
});

describe("API Explorer 目录：响应示例与 curl 派生", () => {
  it("29 个响应示例可序列化：legacy 含 code/data/msg、plain 不含 code", () => {
    for (const endpoint of endpoints) {
      const example = endpoint.responseExample;
      expect(() => JSON.stringify(example), endpoint.id).not.toThrow();
      if (endpoint.envelope === "legacy") {
        expect(Object.keys(example).sort(), endpoint.id).toEqual(["code", "data", "msg"]);
        expect(example.code, endpoint.id).toBe(200);
        expect(example.msg, endpoint.id).toBe("请求成功");
      } else {
        expect(example, endpoint.id).not.toHaveProperty("code");
      }
    }
  });

  it("4 个 plain 响应字段与源文件返回对象一致", () => {
    for (const [id, fields] of Object.entries(PLAIN_RESPONSE_FIELDS)) {
      const endpoint = byId(id);
      expect(Object.keys(endpoint.responseExample).sort(), id)
        .toEqual([...fields].sort());
      const source = readSource(endpoint);
      for (const field of fields) {
        expect(source, `${id}.${field}`).toContain(field);
      }
    }
  });

  it("具名 legacy data 字段在源文件或 helper 里可核", () => {
    const named: Record<string, readonly string[]> = {
      "appbook-login": ["Token", "Account", "Email", "Name", "Img", "UserName", "EmailUsable", "DefaultModule", "ModuleList"],
      "appbook-getpiccaptcha": ["ValidCodeBase64", "ValidCodeReqNo", "IsCode"],
      "appbook-getloginmethods": ["loginEnabled", "accountPasswordEnabled", "smsEnabled", "wechatEnabled", "qqEnabled", "captchaEnabled", "emailRegisterEnabled", "smsRegisterEnabled", "updatedAtMs"],
      "appbook-getaccountbindings": ["Bindings", "EmailUsable", "HasPassword", "QqBound"],
      "appbook-unbindaccount": ["QqBound"],
    };
    for (const [id, fields] of Object.entries(named)) {
      const endpoint = byId(id);
      const data = endpoint.responseExample.data as Record<string, unknown>;
      expect(Object.keys(data).sort(), id).toEqual([...fields].sort());
      const source = `${readSource(endpoint)}\n${PARAM_SOURCE_TEXT}`;
      for (const field of fields) {
        expect(source, `${id}.${field}`).toContain(field);
      }
    }
  });

  it("仅 3 个内容 GET 有错误响应示例，error 文本与源文件 400 一致", () => {
    const withError = endpoints.filter(({errorExample}) => errorExample !== undefined);
    expect(withError.map(({id}) => id).sort()).toEqual([
      "appbook-getbookchapter",
      "appbook-getbookidfang",
      "appbook-getchaptercontent",
    ].sort());
    for (const endpoint of withError) {
      const example = endpoint.errorExample ?? {};
      expect(Object.keys(example), endpoint.id).toEqual(["error"]);
      const message = example.error;
      expect(typeof message, endpoint.id).toBe("string");
      expect(readSource(endpoint), endpoint.id)
        .toContain(`error: "${String(message)}"`);
    }
  });

  it("curl 的 query / header / body 三段与参数说明表一致", () => {
    for (const endpoint of endpoints) {
      const curl = buildApiExplorerCurl(endpoint);
      const params = apiExplorerParameters(endpoint);
      expect(curl, endpoint.id).toContain(`curl -X ${endpoint.method}`);
      expect(curl, endpoint.id).toContain(endpoint.path);
      expect(curl, endpoint.id).not.toContain("undefined");

      const queryNames = params.filter(({in: location}) => location === "query")
        .map(({name}) => name).sort();
      const queryString = /"[^"]+\?([^"?]*)"/u.exec(curl)?.[1] ?? "";
      const actualQuery = queryString === ""
        ? []
        : queryString.split("&").map((pair) => pair.split("=")[0]).sort();
      expect(actualQuery, endpoint.id).toEqual(queryNames);

      const actualHeaders = [...curl.matchAll(/-H "([^:]+):/gu)]
        .map((match) => match[1]).sort();
      expect(actualHeaders, endpoint.id).toEqual(
        params.filter(({in: location}) => location === "header")
          .map(({name}) => name).sort(),
      );

      const bodyNames = params.filter(({in: location}) => location === "body")
        .map(({name}) => name).sort();
      if (bodyNames.length === 0) {
        expect(curl, endpoint.id).not.toContain("-d '");
      } else {
        const payload = /-d '([^']*)'/u.exec(curl)?.[1] ?? "{}";
        expect(Object.keys(JSON.parse(payload) as object).sort(), endpoint.id)
          .toEqual(bodyNames);
      }
    }
  });

  it("默认选中端点存在且 curl / 参数 / 响应均可派生", () => {
    const first = defaultApiExplorerEndpoint();
    expect(first.id).toBe(API_EXPLORER_ENDPOINTS[0]?.id);
    expect(buildApiExplorerCurl(first)).toContain(first.path);
    expect(apiExplorerParameters(first).length).toBeGreaterThan(0);
  });
});

describe("API Explorer 目录：双语键与分类分组", () => {
  it("双语 explorerDetail 完整路径对称，组件 t() 字面量全部可解析且无死键", () => {
    const enKeys = explorerDetailKeys(en);
    const zhKeys = explorerDetailKeys(zhCN);
    expect(zhKeys).toEqual(enKeys);
    expect(enKeys.length).toBeGreaterThan(0);

    const flatEn = flatten(en as never);
    const flatZh = flatten(zhCN as never);
    for (const key of enKeys) {
      expect(typeof flatEn[`${EXPLORER_DETAIL_PREFIX}${key}`], key).toBe("string");
      expect(typeof flatZh[`${EXPLORER_DETAIL_PREFIX}${key}`], key).toBe("string");
    }

    const component = readFileSync(
      path.join(repositoryRoot, "src/components/admin/api/ApiExplorerApp.tsx"),
      "utf8",
    );
    const callKeys = [...component.matchAll(/\bt\(\s*"(api\.[^"]+)"/gu)]
      .map((match) => match[1])
      .filter((key): key is string => key !== undefined);
    expect(callKeys.length).toBeGreaterThan(0);
    for (const key of callKeys) {
      expect(typeof flatEn[key], key).toBe("string");
    }
    expect(new Set(callKeys).size).toBe(enKeys.length);
  });

  it("详情文案按当前在用接口描述信封，不带版本新旧含义", () => {
    const flatEn = flatten(en as never);
    const flatZh = flatten(zhCN as never);
    const zhForbidden = ["旧版", "老版", "过时", "已退役"];
    const enForbidden = /legacy|deprecated|outdated|obsolete|old version|retired/iu;
    for (const key of explorerDetailKeys(en)) {
      const full = `${EXPLORER_DETAIL_PREFIX}${key}`;
      for (const word of zhForbidden) {
        expect(String(flatZh[full]), `${key}.${word}`).not.toContain(word);
      }
      expect(String(flatEn[full]), key).not.toMatch(enForbidden);
    }

    const component = readFileSync(
      path.join(repositoryRoot, "src/components/admin/api/ApiExplorerApp.tsx"),
      "utf8",
    );
    for (const word of zhForbidden) {
      expect(component, word).not.toContain(word);
    }
    expect(component).not.toMatch(/legacy envelope/iu);
    for (const endpoint of endpoints) {
      expect(endpoint.exampleNote ?? "", endpoint.id).not.toContain("旧版");
      expect(endpoint.exampleNote ?? "", endpoint.id).not.toContain("legacy 信封");
    }
  });

  it("分组按分类顺序覆盖全部端点，且中立视图不含 labelKey", () => {
    const groups = buildApiExplorerGroups();
    expect(groups).toHaveLength(API_EXPLORER_CATEGORY_IDS.length);
    expect(groups.map(({key}) => key)).toEqual([...API_EXPLORER_CATEGORY_IDS]);
    expect(groups.flatMap(({endpoints: leaves}) => leaves.map(({id}) => id)).sort())
      .toEqual(endpoints.map(({id}) => id).sort());
    expect(groups.every((group) => !("labelKey" in group))).toBe(true);
  });
});

/**
 * 单元测试运行环境没有 DOM 与 Selection，复制动作无法在测试里执行。
 * 这一组对照组件源码核对用户可见反馈是否齐备，防「点击零反馈」回归。
 */
describe("API Explorer 详情页：复制示例的内容与反馈", () => {
  it("29 段待复制文本拼回单行后仍是完整 curl 命令", () => {
    for (const endpoint of endpoints) {
      const curl = buildApiExplorerCurl(endpoint);
      const lines = curl.split("\n");
      expect(lines.length, endpoint.id).toBeGreaterThan(0);
      expect(lines[0], endpoint.id).toMatch(/^curl -X (GET|POST) "/u);
      for (const line of lines.slice(0, -1)) {
        expect(line, endpoint.id).toMatch(/ \\$/u);
      }
      expect(curl, endpoint.id).not.toMatch(/\r/u);
      expect(curl.trim(), endpoint.id).toBe(curl);
      const command = curl.replace(/ \\\n/gu, " ");
      expect(command, endpoint.id).toContain(endpoint.path);
      expect(command, endpoint.id).not.toContain("undefined");
    }
  });

  it("成功 toast、失败 toast、按钮状态三条反馈齐备，选区先于复制建立且不依赖 Clipboard API", () => {
    const component = readFileSync(
      path.join(repositoryRoot, "src/components/admin/api/ApiExplorerApp.tsx"),
      "utf8",
    );
    const flatEn = flatten(en as never);
    const flatZh = flatten(zhCN as never);
    for (const key of ["copyExample", "copied", "copyFailed"]) {
      const full = `${EXPLORER_DETAIL_PREFIX}${key}`;
      expect(typeof flatEn[full], `en.${key}`).toBe("string");
      expect(typeof flatZh[full], `zh.${key}`).toBe("string");
      expect(String(flatEn[full]).length, `en.${key}`).toBeGreaterThan(0);
      expect(String(flatZh[full]).length, `zh.${key}`).toBeGreaterThan(0);
    }
    expect(String(flatZh[`${EXPLORER_DETAIL_PREFIX}copyFailed`])).toContain("已选中");
    expect(String(flatEn[`${EXPLORER_DETAIL_PREFIX}copyFailed`])).toContain("selected");

    expect(component).toContain('document.execCommand("copy")');
    expect(component).toContain("selectNodeContents(block)");
    expect(component).toContain("selection.addRange(range)");
    expect(component).toContain("ref={curlRef}");
    expect(component.indexOf("selection.addRange(range)"))
      .toBeLessThan(component.indexOf('document.execCommand("copy")'));
    expect(component.match(/showToast\(/gu)?.length ?? 0).toBe(2);
    expect(component).toMatch(/showToast\(labels\.copied, "success"\)/u);
    expect(component).toMatch(/showToast\(labels\.copyFailed, "warning"\)/u);
    expect(component).toContain("setCopied(true)");
    expect(component).not.toContain("navigator.clipboard.writeText");
    expect(component).not.toContain("void copyExample");
    expect(component).not.toContain("copyText(");
    expect(component).not.toContain('document.createElement("textarea")');
  });
});
