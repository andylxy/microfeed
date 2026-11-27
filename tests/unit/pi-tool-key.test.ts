/**
 * Pi 工具密钥管理（ADR-0102，照 ADR-0082 provider 模式）。
 *
 * 覆盖四件只能靠实跑才看得见的事：
 * 1. **store 读写**：setToolKey UPSERT 密文 + hint，readToolKeyCipher 点查，NULL 当未配置；
 * 2. **明文不落库**：setPiToolKeyHandler 收明文调 encryptProviderKey，库里只有密文+hint，
 *    响应只回 hint（末四位由服务端 `providerKeyHint` 算，前端不另算）；
 * 3. **列表只回 hint**：listPiToolsHandler 下发 needsKey + apiKeyHint，不返密文/明文；
 * 4. **装配门控**：声明需要 key 的工具，缺 key / 密文不可解时跳过注册，可解时注册。
 *
 * 当前 `PI_TOOL_CONFIG_REQUIREMENTS` 只有 weatherCurrent 声明 url（无 key 需求），门控用例在
 * 测试内临时加需求，夹具的 afterEach 负责复位。
 */

import {createRegistry} from "@earendil-works/pi-durable";
import {describe, expect, it} from "vitest";

import {
  listToolRegistry,
  readToolKeyCipher,
  setToolEnabled,
  setToolKey,
} from "@/server/pi/tool-registry-store";
import {
  listPiToolsHandler,
  setPiToolKeyHandler,
} from "@/server/pi/agent-preset-handlers";
import {
  installPiTools,
  PI_TOOL_CONFIG_REQUIREMENTS,
  PI_TOOL_NAMES,
} from "@/server/pi/tools/registry";
import {decryptProviderKey, encryptProviderKey} from "@/server/pi/key-crypto";
import {emptyPiDatabase} from "./support/pi-sqlite-db";
import {restoreToolConfigAfterEach, testProviderKeyEnv} from "./support/pi-tool-config-fixture";

// 钩子只能在测试文件顶层注册（理由见夹具注释）：每个用例结束后把配置清单还原。
restoreToolConfigAfterEach();

describe("tool-registry-store 密钥读写", () => {
  it("readToolKeyCipher 无行/NULL 返回 null（未配置 key）", async () => {
    const db = emptyPiDatabase();
    expect(await readToolKeyCipher(db, "weatherCurrent")).toBeNull();
  });

  it("setToolKey UPSERT 密文 + hint，行不存在也建行（enabled 默认 1）", async () => {
    const db = emptyPiDatabase();
    await setToolKey(db, "weatherCurrent", {cipher: "cipher-1", hint: "…abcd"});
    expect(await readToolKeyCipher(db, "weatherCurrent")).toBe("cipher-1");
    const rows = await listToolRegistry(db);
    const row = rows.find((r) => r.name === "weatherCurrent");
    expect(row?.enabled).toBe(true);
    expect(row?.apiKeyHint).toBe("…abcd");
    // 重复覆盖：cipher 与 hint 都更新为最新值。
    await setToolKey(db, "weatherCurrent", {cipher: "cipher-2", hint: "…wxyz"});
    expect(await readToolKeyCipher(db, "weatherCurrent")).toBe("cipher-2");
    expect((await listToolRegistry(db)).find((r) => r.name === "weatherCurrent")?.apiKeyHint)
      .toBe("…wxyz");
  });

  it("setToolEnabled 不覆盖已存的密钥列", async () => {
    const db = emptyPiDatabase();
    await setToolKey(db, "weatherCurrent", {cipher: "cipher-1", hint: "…abcd"});
    await setToolEnabled(db, "weatherCurrent", false);
    expect(await readToolKeyCipher(db, "weatherCurrent")).toBe("cipher-1");
    expect((await listToolRegistry(db)).find((r) => r.name === "weatherCurrent")?.enabled)
      .toBe(false);
  });
});

describe("setPiToolKeyHandler 明文加密", () => {
  it("未声明 key 的工具也可保存（结构统一），非对话工具名 400", async () => {
    const db = emptyPiDatabase();
    // 映射里没有工具声明 key，但每个工具都有同构的输入位置且都能保存。
    const result = await setPiToolKeyHandler(
      db, testProviderKeyEnv(), "timeNow", {apiKey: "sk-x"},
    );
    expect(result.hint).toBe("…" + "sk-x".slice(-4));
    await expect(
      setPiToolKeyHandler(db, testProviderKeyEnv(), "writeTaskUpdate", {apiKey: "sk-x"}),
    ).rejects.toMatchObject({status: 400, i18nKey: "errors.pi.invalidInput"});
  });

  it("填 key 后库里只有密文 + hint，明文不落库且可解密，响应回 hint", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    const plaintext = "sk-1234567890abcd";
    const result = await setPiToolKeyHandler(
      db, testProviderKeyEnv(), "weatherCurrent", {apiKey: plaintext},
    );
    // 末四位 hint 由服务端算，前端直接用它回显。
    expect(result.hint).toBe("…abcd");
    const cipher = await readToolKeyCipher(db, "weatherCurrent");
    expect(cipher).not.toBeNull();
    expect(cipher).not.toContain(plaintext);
    expect(await decryptProviderKey(testProviderKeyEnv(), cipher!)).toBe(plaintext);
    const row = (await listToolRegistry(db)).find((r) => r.name === "weatherCurrent");
    expect(row?.apiKeyHint).toBe(result.hint);
  });

  it("空 key / 非字符串 / 超长 400", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    for (const bad of [{apiKey: ""}, {apiKey: "   "}, {apiKey: 42}, {apiKey: "x".repeat(513)}]) {
      await expect(
        setPiToolKeyHandler(db, testProviderKeyEnv(), "weatherCurrent", bad),
      ).rejects.toMatchObject({status: 400, i18nKey: "errors.pi.invalidInput"});
    }
  });
});

describe("listPiToolsHandler 列表下发", () => {
  it("needsKey 从映射查、apiKeyHint 只回末四位，密文/明文不进响应", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    await setToolKey(db, "weatherCurrent", {cipher: "cipher-secret", hint: "…abcd"});
    const {entries} = await listPiToolsHandler(db);
    const weather = entries.find((e) => e.name === "weatherCurrent");
    expect(weather?.needsKey).toBe(true);
    expect(weather?.apiKeyHint).toBe("…abcd");
    expect(JSON.stringify(weather)).not.toContain("cipher-secret");
    const other = entries.find((e) => e.name === "timeNow");
    expect(other?.needsKey).toBe(false);
  });
});

describe("installPiTools 密钥门控（双条件）", () => {
  it("声明需要 key 但缺 key：跳过该工具，其余照常注册", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
    expect(names).not.toContain("weatherCurrent");
    expect(names).toContain("timeNow");
    expect(names).toHaveLength(PI_TOOL_NAMES.length - 1);
  });

  it("填了可用 key：工具注册成功", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    await setToolKey(
      db, "weatherCurrent", await encryptProviderKey(testProviderKeyEnv(), "sk-valid-key"),
    );
    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
    expect(names).toContain("weatherCurrent");
    expect(names).toHaveLength(PI_TOOL_NAMES.length);
  });

  it("密文不可解（坏密文/错 KEK）：fail-closed 跳过", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    // 用错误 KEK 生成密文，装配时用正确 KEK 解密会失败。
    await setToolKey(
      db, "weatherCurrent",
      await encryptProviderKey({UPLOAD_SIGNING_KEY: "wrong-kek"}, "sk-valid-key"),
    );
    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
    expect(names).not.toContain("weatherCurrent");
  });

  it("现状映射（weatherCurrent 声明 url，无 key）：工具照常注册，url 宽门控零跳过", async () => {
    const db = emptyPiDatabase();
    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = (await registry.snapshot()).tools().map(({tool}) => tool.name);
    expect(names).toHaveLength(PI_TOOL_NAMES.length);
    expect(names).toContain("weatherCurrent");
  });
});
