/**
 * Pi 工具 url + 自定义 header 外置（ADR-0103，照 ADR-0102 key 模式 + provider base_url 先例）。
 *
 * 覆盖五件只能靠实跑才看得见的事：
 * 1. **store 读写**：setToolBaseUrl / setToolHeaders UPSERT，readToolBaseUrl / readToolHeadersCipher
 *    点查，NULL 当未配置；header 名字从密文对象的键派生；ext 槽保持 NULL（本功能不读写 ext）。
 * 2. **handler 校验与加密**：setPiToolUrlHandler 非 https 400；setPiToolHeadersHandler 逐值加密
 *    入库、值明文不落库、合并写保留未提交的名字、remove 真删；列表只回 url 明文 + header 名字数组。
 * 3. **装配门控按敏感度分流**：url 宽（base_url 空 → 照常注册 + 工具内回落默认；非 https → 跳过）、
 *    headers `required` 缺或坏 → 跳过、headers `optional` 缺 → 照常注册、坏 → 跳过。
 * 4. **工具内消费**：readToolRequestHeaders 逐值解密返回可交给 fetch 的扁平对象，未配置返回 {}。
 * 5. **天气工具 url 回落**：声明 url 但 base_url 空时照常注册（execute 内回落 `ENDPOINT`）。
 *
 * `PI_TOOL_CONFIG_REQUIREMENTS` 现含 `weatherCurrent: {key: false, url: true, headers: "optional"}`
 * 与 21 条 `{key: false, url: false, headers: false}`（三属性必填，ADR-0106）。
 * 用例需要 `required` 语义时临时改写 weatherCurrent 的 headers 值，夹具的 afterEach 负责复位。
 */

import {createRegistry} from "@earendil-works/pi-durable";
import {describe, expect, it} from "vitest";

import {
  listToolRegistry,
  readToolBaseUrl,
  readToolHeadersCipher,
  readToolRequestHeaders,
  setToolBaseUrl,
  setToolHeaders,
} from "@/server/pi/tool-registry-store";
import {
  listPiToolsHandler,
  setPiToolHeadersHandler,
  setPiToolUrlHandler,
} from "@/server/pi/agent-preset-handlers";
import {
  installPiTools,
  PI_TOOL_CONFIG_REQUIREMENTS,
  PI_TOOL_NAMES,
  hasExternalToolConfig,
  piToolConfigRequirement,
} from "@/server/pi/tools/registry";
import {decryptProviderKey, encryptProviderKey} from "@/server/pi/key-crypto";
import {emptyPiDatabase} from "./support/pi-sqlite-db";
import {restoreToolConfigAfterEach, testProviderKeyEnv} from "./support/pi-tool-config-fixture";

// 钩子只能在测试文件顶层注册（理由见夹具注释）：每个用例结束后把配置清单还原。
restoreToolConfigAfterEach();

/** 直接读一行原始列，验 ext 槽没被本功能占用。 */
async function rawColumns(db: ReturnType<typeof emptyPiDatabase>, name: string) {
  return db.prepare(
    "SELECT base_url, headers_cipher, ext1, ext10 FROM pi_tool_registry WHERE name = ?",
  ).bind(name).first();
}

describe("tool-registry-store url/headers 读写", () => {
  it("readToolBaseUrl 无行/NULL 返回 null（未配置 url）", async () => {
    const db = emptyPiDatabase();
    expect(await readToolBaseUrl(db, "weatherCurrent")).toBeNull();
    expect(await readToolHeadersCipher(db, "weatherCurrent")).toBeNull();
    expect(await readToolRequestHeaders(db, testProviderKeyEnv(), "weatherCurrent")).toEqual({});
  });

  it("setToolBaseUrl UPSERT url，行不存在也建行（enabled 默认 1），不动 key 列", async () => {
    const db = emptyPiDatabase();
    await setToolBaseUrl(db, "weatherCurrent", "https://api.example.com/v1");
    expect(await readToolBaseUrl(db, "weatherCurrent")).toBe("https://api.example.com/v1");
    const rows = await listToolRegistry(db);
    const row = rows.find((r) => r.name === "weatherCurrent");
    expect(row?.enabled).toBe(true);
    expect(row?.baseUrl).toBe("https://api.example.com/v1");
    // 重复覆盖。
    await setToolBaseUrl(db, "weatherCurrent", "https://api.example.com/v2");
    expect(await readToolBaseUrl(db, "weatherCurrent")).toBe("https://api.example.com/v2");
  });

  it("setToolHeaders UPSERT 密文，名字从密文对象的键派生，ext 槽保持 NULL", async () => {
    const db = emptyPiDatabase();
    await setToolHeaders(db, "weatherCurrent", "{\"X-Api-Key\":\"cipher-1\"}");
    expect(await readToolHeadersCipher(db, "weatherCurrent"))
      .toBe("{\"X-Api-Key\":\"cipher-1\"}");
    const row = (await listToolRegistry(db)).find((r) => r.name === "weatherCurrent");
    expect(row?.headersNames).toEqual(["X-Api-Key"]);
    // ext 槽未被占用（默认 NULL）——本功能不读写 ext。
    const raw = await rawColumns(db, "weatherCurrent");
    expect(raw?.["ext1"] ?? null).toBeNull();
    expect(raw?.["ext10"] ?? null).toBeNull();
  });

  it("readToolRequestHeaders 逐值解密；未配置返回空对象；错 KEK 抛错", async () => {
    const db = emptyPiDatabase();
    const encrypted = await encryptProviderKey(testProviderKeyEnv(), "Bearer sk-token");
    await setToolHeaders(db, "weatherCurrent", JSON.stringify({Authorization: encrypted.cipher}));
    expect(await readToolRequestHeaders(db, testProviderKeyEnv(), "weatherCurrent"))
      .toEqual({Authorization: "Bearer sk-token"});
    // 错 KEK：不静默降级成空头，直接抛（装配门控已拦，这里是第二道）。
    await expect(
      readToolRequestHeaders(db, {UPLOAD_SIGNING_KEY: "wrong-kek"}, "weatherCurrent"),
    ).rejects.toBeTruthy();
  });
});

describe("setPiToolUrlHandler / setPiToolHeadersHandler 校验与加密", () => {
  it("未声明 url 的工具也可保存（结构统一），非对话工具名 400", async () => {
    const db = emptyPiDatabase();
    // 结构统一后 needsUrl 只标注「工具是否消费」，不再限制写入。
    await setPiToolUrlHandler(db, "timeNow", {url: "https://x.com"});
    expect(await readToolBaseUrl(db, "timeNow")).toBe("https://x.com");
    await expect(setPiToolUrlHandler(db, "writeTaskUpdate", {url: "https://x.com"}))
      .rejects.toMatchObject({status: 400, i18nKey: "errors.pi.invalidInput"});
  });

  it("非 https / 空 / 超长 url 400", async () => {
    const db = emptyPiDatabase();
    for (const bad of [
      {url: "http://api.example.com"},  // 非 https
      {url: ""},
      {url: "   "},
      {url: "x".repeat(513)},
    ]) {
      await expect(setPiToolUrlHandler(db, "weatherCurrent", bad))
        .rejects.toMatchObject({status: 400, i18nKey: "errors.pi.invalidInput"});
    }
  });

  it("合法 https url 入库（明文列可回显），带 query 的网关地址也接受", async () => {
    const db = emptyPiDatabase();
    await setPiToolUrlHandler(db, "weatherCurrent", {url: "https://api.example.com/v1"});
    expect(await readToolBaseUrl(db, "weatherCurrent")).toBe("https://api.example.com/v1");
    // 自建网关常带 `?apikey=…`：工具内用 URL + searchParams 拼参，不会拼出第二个 `?`。
    await setPiToolUrlHandler(db, "weatherCurrent", {url: "https://gw.example.com/weather?apikey=k"});
    expect(await readToolBaseUrl(db, "weatherCurrent")).toBe("https://gw.example.com/weather?apikey=k");
  });

  it("setPiToolHeadersHandler 逐值加密，值明文不落库、名字回给前端", async () => {
    const db = emptyPiDatabase();
    const plaintext = "Bearer sk-secret-token";
    const result = await setPiToolHeadersHandler(
      db, testProviderKeyEnv(), "weatherCurrent",
      {headers: {"Authorization": plaintext}},
    );
    expect(result.headersNames).toEqual(["Authorization"]);
    const cipher = await readToolHeadersCipher(db, "weatherCurrent");
    expect(cipher).not.toBeNull();
    expect(cipher).not.toContain(plaintext);
    const cipherByName = JSON.parse(cipher!) as Record<string, string>;
    expect(await decryptProviderKey(testProviderKeyEnv(), cipherByName["Authorization"]!))
      .toBe(plaintext);
  });

  it("合并写：只提交新名字时原有 header 保留；remove 才真删", async () => {
    const db = emptyPiDatabase();
    // 先落两个头。
    await setPiToolHeadersHandler(
      db, testProviderKeyEnv(), "weatherCurrent",
      {headers: {Authorization: "Bearer a", "X-Env": "prod"}},
    );
    // 只提交一个新头：原有两个必须原样保留（值仍是密文，未重填也能用）。
    const merged = await setPiToolHeadersHandler(
      db, testProviderKeyEnv(), "weatherCurrent", {headers: {"X-Trace": "on"}},
    );
    expect(merged.headersNames.sort()).toEqual(["Authorization", "X-Env", "X-Trace"]);
    expect(await readToolRequestHeaders(db, testProviderKeyEnv(), "weatherCurrent"))
      .toEqual({Authorization: "Bearer a", "X-Env": "prod", "X-Trace": "on"});
    // 只删一个：其余两个还在。
    const afterRemove = await setPiToolHeadersHandler(
      db, testProviderKeyEnv(), "weatherCurrent", {remove: ["X-Env"]},
    );
    expect(afterRemove.headersNames.sort()).toEqual(["Authorization", "X-Trace"]);
    // 全删光：密文写成空串（读路径当「未配置」）。
    const emptied = await setPiToolHeadersHandler(
      db, testProviderKeyEnv(), "weatherCurrent", {remove: ["Authorization", "X-Trace"]},
    );
    expect(emptied.headersNames).toEqual([]);
    expect(await readToolHeadersCipher(db, "weatherCurrent")).toBe("");
    expect(await readToolRequestHeaders(db, testProviderKeyEnv(), "weatherCurrent")).toEqual({});
  });

  it("required 声明同样开放写入入口", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: false, url: true, headers: "required"};
    const db = emptyPiDatabase();
    const result = await setPiToolHeadersHandler(
      db, testProviderKeyEnv(), "weatherCurrent", {headers: {"X-Key": "v"}},
    );
    expect(result.headersNames).toEqual(["X-Key"]);
  });

  it("未声明 headers 的工具也可保存，非对话工具名 400", async () => {
    const db = emptyPiDatabase();
    const result = await setPiToolHeadersHandler(
      db, testProviderKeyEnv(), "timeNow", {headers: {"X-Key": "v"}},
    );
    expect(result.headersNames).toEqual(["X-Key"]);
    await expect(
      setPiToolHeadersHandler(db, testProviderKeyEnv(), "writeTaskUpdate", {headers: {"X-Key": "v"}}),
    ).rejects.toMatchObject({status: 400, i18nKey: "errors.pi.invalidInput"});
  });

  it("非法 header 名 / 空值 / 无操作 / 超量 400", async () => {
    const db = emptyPiDatabase();
    const badBodies = [
      {headers: {"Bad Name": "v"}},          // 空格
      {headers: {"Bad:Name": "v"}},          // 冒号
      {headers: {"X-Key": ""}},              // 空值
      // `__proto__` 过得了 token 正则，但赋给普通对象会命中原型 setter、静默写不进去，
      // 必须在入口 400。注意字面量 `{__proto__: "v"}` 只是设置原型，读不出自有键，
      // 故要用 JSON.parse 造出真正的自有属性。
      {headers: JSON.parse("{\"__proto__\":\"v\"}") as Record<string, string>},
      {remove: ["__proto__"]},
      {},                                     // 既没有 headers 也没有 remove = 无操作
      {remove: ["不合法 名字"]},              // remove 里的名字同样要过 token 校验
      {headers: Object.fromEntries(Array.from({length: 21}, (_, i) => [`H${i}`, "v"]))}, // 超 20
    ];
    for (const bad of badBodies) {
      await expect(
        setPiToolHeadersHandler(db, testProviderKeyEnv(), "weatherCurrent", bad),
      ).rejects.toMatchObject({status: 400, i18nKey: "errors.pi.invalidInput"});
    }
  });
});

describe("listPiToolsHandler 列表下发 url/header 字段", () => {
  it("needsUrl/baseUrl 明文可回显、headersMode/headersNames 只回名字，值不进响应", async () => {
    const db = emptyPiDatabase();
    await setToolBaseUrl(db, "weatherCurrent", "https://api.example.com/v1");
    await setToolHeaders(db, "weatherCurrent", "{\"X-Api-Key\":\"cipher-secret\"}");
    const {entries} = await listPiToolsHandler(db);
    const weather = entries.find((e) => e.name === "weatherCurrent");
    expect(weather?.needsUrl).toBe(true);
    expect(weather?.baseUrl).toBe("https://api.example.com/v1");
    // optional 声明同样开放填写入口（headersMode 只看「声明了没有」）。
    expect(weather?.headersMode).toBe("optional");
    expect(weather?.headersNames).toEqual(["X-Api-Key"]);
    expect(JSON.stringify(weather)).not.toContain("cipher-secret");
    const other = entries.find((e) => e.name === "timeNow");
    expect(other?.needsUrl).toBe(false);
    expect(other?.headersMode).toBeNull();
    expect(other?.headersNames).toEqual([]);
  });

  it("hasExternalConfig 区分外部工具与内部数据工具（ADR-0104）", async () => {
    const db = emptyPiDatabase();
    const {entries} = await listPiToolsHandler(db);
    const weather = entries.find((e) => e.name === "weatherCurrent");
    expect(weather?.hasExternalConfig).toBe(true);
    expect(weather?.headersMode).toBe("optional");
    // 21 个内部数据工具全部 false：管理页据此显示「无需连接配置」。
    const internal = entries.filter((e) => e.name !== "weatherCurrent");
    expect(internal).toHaveLength(PI_TOOL_NAMES.length - 1);
    expect(internal.every((e) => e.hasExternalConfig === false)).toBe(true);
    expect(internal.every((e) => e.headersMode === null)).toBe(true);
    expect(internal.every((e) => e.needsKey === false)).toBe(true);
  });
});

describe("配置清单完整性（ADR-0104）", () => {
  it("测试库的 pi_tool_registry 列集与 0225+0229+0230 三条迁移一致（17 列）", async () => {
    // 手工维护的测试库（support/pi-sqlite-db.ts 逐条 ALTER）最容易与迁移漂移：漏一条 ALTER
    // 就会让「读某列」在生产能跑、在测试报 no such column，或反过来。这里按列名逐条对比。
    const db = emptyPiDatabase();
    const result = await db.prepare("PRAGMA table_info(pi_tool_registry)").all();
    const columns = result.results.map((row) => String(row.name));
    expect(columns).toEqual([
      "name", "enabled", "updated_at",
      "api_key_cipher", "api_key_hint",
      "base_url", "headers_cipher",
      "ext1", "ext2", "ext3", "ext4", "ext5", "ext6", "ext7", "ext8", "ext9", "ext10",
    ]);
  });

  it("每个对话工具都登记了一行，清单里没有多余名字", () => {
    const declared = Object.keys(PI_TOOL_CONFIG_REQUIREMENTS).sort();
    expect(declared).toEqual([...PI_TOOL_NAMES].sort());
  });

  it("只有天气工具开了外部配置，其余 21 个三属性全关", () => {
    const withConfig = PI_TOOL_NAMES.filter((name) =>
      hasExternalToolConfig(PI_TOOL_CONFIG_REQUIREMENTS[name]),
    );
    expect(withConfig).toEqual(["weatherCurrent"]);
    // ADR-0106：三属性必填，21 个内部工具都必须写出三条 false（不是空对象）。
    const internal = PI_TOOL_NAMES.filter((name) => name !== "weatherCurrent");
    expect(internal).toHaveLength(PI_TOOL_NAMES.length - 1);
    for (const name of internal) {
      expect(PI_TOOL_CONFIG_REQUIREMENTS[name]).toEqual({
        key: false, url: false, headers: false,
      });
    }
  });

  it("piToolConfigRequirement 对陌生名字返回 undefined（旧版本残留行不炸）", () => {
    expect(piToolConfigRequirement("weatherCurrent")).toEqual({
      key: false, url: true, headers: "optional",
    });
    expect(piToolConfigRequirement("noSuchTool")).toBeUndefined();
  });
});

describe("installPiTools 装配门控（url 宽 / headers 分 optional·required）", () => {
  it("声明 url 但 base_url 空：照常注册（工具内回落默认）", async () => {
    const db = emptyPiDatabase();
    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
    expect(names).toContain("weatherCurrent");
    expect(names).toHaveLength(PI_TOOL_NAMES.length);
  });

  it("声明 url 且 base_url 合法 https：照常注册", async () => {
    const db = emptyPiDatabase();
    await setToolBaseUrl(db, "weatherCurrent", "https://api.example.com/v1");
    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
    expect(names).toContain("weatherCurrent");
  });

  it("声明 url 但 base_url 非 https：跳过（SSRF 红线，不回落）", async () => {
    const db = emptyPiDatabase();
    await setToolBaseUrl(db, "weatherCurrent", "http://api.example.com/v1");
    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
    expect(names).not.toContain("weatherCurrent");
  });

  it("headers optional 且缺密文：照常注册（不填是合法状态）", async () => {
    const db = emptyPiDatabase();
    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
    expect(names).toContain("weatherCurrent");
    expect(names).toHaveLength(PI_TOOL_NAMES.length);
  });

  it("headers required 且缺密文：跳过", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: false, url: true, headers: "required"};
    const db = emptyPiDatabase();
    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
    expect(names).not.toContain("weatherCurrent");
  });

  it("headers 密文可解：注册（optional 与 required 都注册）", async () => {
    for (const strength of ["optional", "required"] as const) {
      PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: false, url: true, headers: strength};
      const db = emptyPiDatabase();
      const encrypted = await encryptProviderKey(testProviderKeyEnv(), "Bearer sk-token");
      await setToolHeaders(
        db, "weatherCurrent", JSON.stringify({Authorization: encrypted.cipher}),
      );
      const registry = createRegistry();
      await installPiTools(registry, db, "u1", testProviderKeyEnv());
      const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
      expect(names, strength).toContain("weatherCurrent");
    }
  });

  it("headers 密文不可解（错 KEK）：fail-closed 跳过（optional 也一样）", async () => {
    const db = emptyPiDatabase();
    const encrypted = await encryptProviderKey(
      {UPLOAD_SIGNING_KEY: "wrong-kek"}, "Bearer sk-token",
    );
    await setToolHeaders(db, "weatherCurrent", JSON.stringify({Authorization: encrypted.cipher}));
    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
    expect(names).not.toContain("weatherCurrent");
  });

  it("未声明 url/headers 的工具不受影响（timeNow 照常）", async () => {
    const db = emptyPiDatabase();
    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
    expect(names).toContain("timeNow");
    expect(names).toHaveLength(PI_TOOL_NAMES.length);
  });
});
