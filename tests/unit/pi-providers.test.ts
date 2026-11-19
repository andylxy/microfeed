/**
 * AI 提供商（D7 + ADR-0082）的校验、密钥加密存取与失败切换。
 *
 * 钉住五件容易退化的行为：
 * 1. `base_url` 只放 https，且内网/回环/链路本地一律拒（SSRF 入口）；
 * 2. `isRetryable` 三档分类：429/5xx/超时切，400/401/403 不切，未知不切；
 * 3. `callWithFallback` 按 priority 顺序走、可切错误继续、不可切立即抛、全失败 502；
 * 4. 密钥加密存 D1：写路径只落密文 + hint、响应无明文；读路径按行 id 解密注入 SDK；
 * 5. 名称与请求 ID 分离：改 name 不污染发给上游的 model id。
 */

import {describe, expect, it, vi} from "vitest";

import {piAiProviderCreateSchema, isSafePiProviderUrl} from "@/shared/Pi";
import {
  buildModels,
  callWithFallback,
  isRetryable,
  listModelChoices,
  modelTargets,
  pickPreferredThirdParty,
  providerDefect,
  resolveModelChoice,
  type PiModelLookup,
  type PiModelTarget,
  type PiProviderDefect,
} from "@/server/pi/providers";
import {
  createPiAiProviderHandler,
  listPiAiProvidersHandler,
  updatePiAiProviderHandler,
  togglePiAiProviderHandler,
} from "@/server/pi/handlers";
import {
  createAiProvider,
  listAiProviders,
  readProviderKeyCipher,
  recordAiProviderError,
  toggleAiProvider,
  deleteAiProvider,
} from "@/server/pi/store";
import {createDbCredentialStore} from "@/server/pi/db-credential-store";
import {
  decryptProviderKey,
  encryptProviderKey,
  providerKeyHint,
} from "@/server/pi/key-crypto";
import {expectPiError} from "./support/pi-errors";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";
const TEST_KEK = "test-upload-signing-key";
const TEST_KEY = "sk-test-key-1234";

/** 建行时预置一枚合法密文 + hint（模拟已换 key 的 provider）。 */
async function seedCipher(key: string = TEST_KEY): Promise<{cipher: string; hint: string}> {
  const result = await encryptProviderKey({UPLOAD_SIGNING_KEY: TEST_KEK}, key);
  return {cipher: result.cipher, hint: result.hint};
}

async function seedProvider(
  db: PiSqliteDb,
  id: string,
  overrides: {
    priority?: number;
    enabled?: boolean;
    baseUrl?: string;
    owner?: string;
    cipher?: string | null;
    hint?: string;
  } = {},
): Promise<void> {
  const now = "2026-11-17 03:00:00";
  const key = overrides.cipher === undefined
    ? await seedCipher()
    : {cipher: overrides.cipher, hint: overrides.hint ?? ""};
  db.database.prepare(
    "INSERT INTO pi_ai_provider (id, owner_user_id, name, base_url, model_id, api_type, api_key_ref, api_key_cipher, api_key_hint, priority, enabled, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    id, overrides.owner ?? OWNER, `p-${id}`, overrides.baseUrl ?? "https://api.example.com/v1", `m-${id}`,
    "openai-completions", "PI_TEST_KEY", key.cipher, key.hint,
    overrides.priority ?? 100, overrides.enabled === false ? 0 : 1, now, now,
  );
}

function registryOf(entries: {id: string; provider: string}[]): PiModelLookup {
  return {
    getModels: () => entries.map((entry) => ({...entry, api: "openai-completions"})),
  };
}

function httpError(status: number): Error {
  return Object.assign(new Error(`HTTP ${status}`), {status});
}

/** 取第一行并在空表时直接失败（`noUncheckedIndexedAccess` 下比 `!` 更清楚）。 */
function first<T>(items: readonly T[]): T {
  const value = items[0];
  if (value === undefined) throw new Error("expected at least one row");
  return value;
}

describe("isSafePiProviderUrl", () => {
  it("https 公网地址通过", () => {
    expect(isSafePiProviderUrl("https://api.openai.com/v1")).toBe(true);
    expect(isSafePiProviderUrl("https://dashscope.aliyuncs.com/compatible-mode/v1")).toBe(true);
  });

  it("http 与非法 URL 拒绝", () => {
    expect(isSafePiProviderUrl("http://api.example.com/v1")).toBe(false);
    expect(isSafePiProviderUrl("api.example.com")).toBe(false);
    expect(isSafePiProviderUrl("")).toBe(false);
  });

  it("内网 / 回环 / 链路本地 / .local 一律拒绝", () => {
    for (const url of [
      "https://localhost/v1", "https://127.0.0.1/v1", "https://127.0.0.8/v1",
      "https://[::1]/v1", "https://10.1.2.3/v1", "https://172.16.0.1/v1",
      "https://172.31.255.255/v1", "https://192.168.1.1/v1",
      "https://169.254.169.254/latest/meta-data", "https://internal.local/v1",
    ]) {
      expect(isSafePiProviderUrl(url), url).toBe(false);
    }
  });

  it("非规范写法与尾点绕过都被拦", () => {
    for (const url of [
      "https://localhost./v1", "https://LOCALHOST./v1", "https://internal.local./v1",
      "https://2130706433/v1", "https://0x7f000001/v1", "https://0177.0.0.1/v1",
      "https://127.0.0.1./v1", "https://100.64.0.1/v1", "https://metadata.google.internal/v1",
    ]) {
      expect(isSafePiProviderUrl(url), url).toBe(false);
    }
  });

  it("IPv6 的 ULA / 链路本地 / IPv4-mapped 也拒绝，公网 IPv6 放行", () => {
    for (const url of [
      "https://[fd00::1]/v1", "https://[fc00::1]/v1", "https://[fe80::1]/v1",
      "https://[febf::1]/v1", "https://[::ffff:127.0.0.1]/v1",
    ]) {
      expect(isSafePiProviderUrl(url), url).toBe(false);
    }
    expect(isSafePiProviderUrl("https://[2606:4700:4700::1111]/v1")).toBe(true);
  });

  it("带凭据的 URL 拒绝（密钥会进请求行与日志）", () => {
    expect(isSafePiProviderUrl("https://user:pass@api.example.com/v1")).toBe(false);
  });
});

describe("piAiProviderCreateSchema", () => {
  it("放开 1 个 apiKey 字段；secret/key 等拼错字段仍被 strict 拒绝", () => {
    const base = {
      name: "p1",
      baseUrl: "https://api.example.com/v1",
      modelId: "m1",
    };
    expect(piAiProviderCreateSchema.safeParse({...base, apiKey: "sk-live"}).success).toBe(true);
    for (const extra of [{secret: "sk-live"}, {key: "sk-live"}, {token: "sk-live"}]) {
      expect(piAiProviderCreateSchema.safeParse({...base, ...extra}).success).toBe(false);
    }
  });

  it("apiKeyRef 降级为可选：真实密钥形状与 Secret 名形状都不强求", () => {
    const base = {name: "p1", baseUrl: "https://api.example.com/v1", modelId: "m1"};
    expect(piAiProviderCreateSchema.safeParse(base).success).toBe(true);
    expect(piAiProviderCreateSchema.safeParse({...base, apiKeyRef: "PI_OPENAI_KEY"}).success).toBe(true);
    // 数字开头/超长仍不合法（Secret 名正则仍生效，只是不再必填）。
    expect(piAiProviderCreateSchema.safeParse({...base, apiKeyRef: "1ABC"}).success).toBe(false);
  });

  it("apiKey ≤200 字符（与 modelId 上限一致）", () => {
    const base = {name: "p1", baseUrl: "https://api.example.com/v1", modelId: "m1"};
    expect(piAiProviderCreateSchema.safeParse({...base, apiKey: "k".repeat(200)}).success).toBe(true);
    expect(piAiProviderCreateSchema.safeParse({...base, apiKey: "k".repeat(201)}).success).toBe(false);
  });

  it("base_url 在解析期就拦非 https 与内网 host", () => {
    const base = {name: "p1", modelId: "m1"};
    for (const baseUrl of ["http://api.example.com/v1", "https://127.0.0.1/v1", "https://[::1]/v1"]) {
      expect(piAiProviderCreateSchema.safeParse({...base, baseUrl}).success, baseUrl).toBe(false);
    }
    expect(piAiProviderCreateSchema.safeParse({...base, baseUrl: "https://api.example.com/v1"}).success)
      .toBe(true);
  });

  it("priority 取值 1–999", () => {
    const base = {name: "p1", baseUrl: "https://api.example.com/v1", modelId: "m1"};
    expect(piAiProviderCreateSchema.safeParse({...base, priority: 1}).success).toBe(true);
    expect(piAiProviderCreateSchema.safeParse({...base, priority: 999}).success).toBe(true);
    for (const priority of [0, 1000, -1, 1.5]) {
      expect(piAiProviderCreateSchema.safeParse({...base, priority}).success, String(priority))
        .toBe(false);
    }
  });
});

describe("isRetryable", () => {
  it("限流与 5xx 可切", () => {
    for (const status of [429, 500, 502, 503, 504]) {
      expect(isRetryable(httpError(status)), String(status)).toBe(true);
    }
  });

  it("密钥/参数错与其它 4xx 不切", () => {
    for (const status of [400, 401, 403, 404, 422]) {
      expect(isRetryable(httpError(status)), String(status)).toBe(false);
    }
  });

  it("可切列表之外的 5xx 不切；overloaded 靠文案兜仍可切", () => {
    expect(isRetryable(httpError(501))).toBe(false);
    expect(isRetryable(httpError(505))).toBe(false);
    expect(isRetryable(Object.assign(new Error("overloaded_error"), {status: 529}))).toBe(true);
  });

  it("超时与网络错误可切，普通错误不切", () => {
    expect(isRetryable(new Error("request timeout after 30s"))).toBe(true);
    expect(isRetryable(new Error("fetch failed"))).toBe(true);
    expect(isRetryable(new Error("boom"))).toBe(false);
    expect(isRetryable("not an error")).toBe(false);
  });
});

describe("callWithFallback", () => {
  it("第一家成功就返回，不碰后面", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a");
    const invoke = vi.fn(async (model: {id: string}) => `ok-${model.id}`);
    const result = await callWithFallback({
      db,
      models: registryOf([{id: "m-a", provider: "a"}, {id: "m-b", provider: "b"}]),
      targets: [
        {modelId: "m-a", providerRowId: "a", label: "a"},
        {modelId: "m-b", providerRowId: "b", label: "b"},
      ],
      invoke,
    });
    expect(result).toBe("ok-m-a");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("429 切下一家并写 last_error", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a");
    await seedProvider(db, "b", {priority: 200});
    const invoke = vi.fn(async (model: {provider: string}) => {
      if (model.provider === "a") throw httpError(429);
      return "ok-b";
    });
    const result = await callWithFallback({
      db,
      models: registryOf([{id: "m-a", provider: "a"}, {id: "m-b", provider: "b"}]),
      targets: [
        {modelId: "m-a", providerRowId: "a", label: "a"},
        {modelId: "m-b", providerRowId: "b", label: "b"},
      ],
      invoke,
    });
    expect(result).toBe("ok-b");
    const row = db.database.prepare(
      "SELECT last_error, last_error_at FROM pi_ai_provider WHERE id = 'a'",
    ).get() as {last_error: string | null; last_error_at: string | null};
    expect(row.last_error).toContain("429");
    expect(row.last_error_at).not.toBeNull();
  });

  it("401 立即抛，不再试下一家", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a");
    const invoke = vi.fn(async () => {
      throw httpError(401);
    });
    await expect(callWithFallback({
      db,
      models: registryOf([{id: "m-a", provider: "a"}, {id: "m-b", provider: "b"}]),
      targets: [
        {modelId: "m-a", providerRowId: "a", label: "a"},
        {modelId: "m-b", providerRowId: "b", label: "b"},
      ],
      invoke,
    })).rejects.toMatchObject({status: 401});
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("全部可切错误都失败 → 502 allProvidersFailed", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a");
    await seedProvider(db, "b", {priority: 200});
    await expectPiError(() => callWithFallback({
      db,
      models: registryOf([{id: "m-a", provider: "a"}, {id: "m-b", provider: "b"}]),
      targets: [
        {modelId: "m-a", providerRowId: "a", label: "a"},
        {modelId: "m-b", providerRowId: "b", label: "b"},
      ],
      invoke: async () => {
        throw httpError(503);
      },
    }), "errors.pi.allProvidersFailed", 502);
  });

  it("未注册的 model 跳过，不影响后面的目标", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "b");
    const result = await callWithFallback({
      db,
      models: registryOf([{id: "m-b", provider: "b"}]),
      targets: [
        {modelId: "m-missing", providerRowId: null, label: "workers-ai"},
        {modelId: "m-b", providerRowId: "b", label: "b"},
      ],
      invoke: async () => "ok",
    });
    expect(result).toBe("ok");
  });
});

describe("provider store", () => {
  it("列表按 priority、id 升序；enabledOnly 过滤", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "z", {priority: 10});
    await seedProvider(db, "a", {priority: 10});
    await seedProvider(db, "m", {priority: 50, enabled: false});

    expect((await listAiProviders(db)).map((row) => row.id)).toEqual(["a", "z", "m"]);
    expect((await listAiProviders(db, {enabledOnly: true})).map((row) => row.id))
      .toEqual(["a", "z"]);
  });

  it("物理删后不留行，密文随行消失", async () => {
    const db = emptyPiDatabase();
    const created = await createAiProvider(db, OWNER, "p1", {
      name: "p1", baseUrl: "https://api.example.com/v1", modelId: "m1",
      apiKeyRef: "", cipher: (await seedCipher()).cipher, apiKeyHint: "…1234",
    });
    expect(await deleteAiProvider(db, created.id)).toBe(true);
    expect(await listAiProviders(db)).toHaveLength(0);
    expect(await readProviderKeyCipher(db, "p1")).toBeNull();
  });

  it("toggle 0 行 = 不存在；recordAiProviderError 写 last_error", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a");
    expect(await toggleAiProvider(db, "missing", true)).toBe(false);
    expect(await toggleAiProvider(db, "a", false)).toBe(true);
    expect(first(await listAiProviders(db)).enabled).toBe(false);
    await recordAiProviderError(db, "a", "429 rate limited");
    expect(first(await listAiProviders(db)).lastError).toBe("429 rate limited");
  });
});

describe("key-crypto 加密往返（ADR-0082 D2）", () => {
  it("合法密文是 3 段 JSON、可解密回原文；hint = … + 末四位", async () => {
    const {cipher, hint} = await encryptProviderKey({UPLOAD_SIGNING_KEY: TEST_KEK}, TEST_KEY);
    const parsed = JSON.parse(cipher) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(["ciphertext", "iv", "version"]);
    expect(parsed.version).toBe(1);
    expect(hint).toBe(`…${TEST_KEY.slice(-4)}`);
    expect(hint).toHaveLength(5);
    expect(await decryptProviderKey({UPLOAD_SIGNING_KEY: TEST_KEK}, cipher)).toBe(TEST_KEY);
  });

  it("KEK 缺失 → missingEncryptionKey，不产生密文", async () => {
    await expect(encryptProviderKey({UPLOAD_SIGNING_KEY: ""}, TEST_KEY))
      .rejects.toMatchObject({i18nKey: "errors.cloudUsage.missingEncryptionKey"});
  });

  it("密文格式非法（version=2）→ 解密抛错（fail-closed，不返回空 key）", async () => {
    const badCipher = JSON.stringify({ciphertext: "x", iv: "y", version: 2});
    await expect(decryptProviderKey({UPLOAD_SIGNING_KEY: TEST_KEK}, badCipher))
      .rejects.toBeDefined();
    expect(providerKeyHint(TEST_KEY)).toHaveLength(5);
  });
});

describe("provider handlers（ADR-0082 D4）", () => {
  const env = {UPLOAD_SIGNING_KEY: TEST_KEK};

  it("拼错密钥字段 secret → 400；apiKey 字段合法", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => createPiAiProviderHandler(db, OWNER, {
      name: "p1", baseUrl: "https://api.example.com/v1", modelId: "m1",
      secret: "sk-live",
    }, env), "errors.pi.providerConfigInvalid", 400);
    expect(await listPiAiProvidersHandler(db)).toEqual({entries: []});
  });

  it("http 的 base_url → 400", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => createPiAiProviderHandler(db, OWNER, {
      name: "p1", baseUrl: "http://api.example.com/v1", modelId: "m1", apiKey: TEST_KEY,
    }, env), "errors.pi.providerConfigInvalid", 400);
  });

  it("启用态缺 key → 500；带 apiKey → 201 且只落密文+hint", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => createPiAiProviderHandler(db, OWNER, {
      name: "p1", baseUrl: "https://api.example.com/v1", modelId: "m1",
    }, env), "errors.pi.providerConfigInvalid", 500);

    const created = await createPiAiProviderHandler(db, OWNER, {
      name: "p1", baseUrl: "https://api.example.com/v1", modelId: "m1", apiKey: TEST_KEY,
    }, env);
    expect(created.apiKeyHint).toBe(`…${TEST_KEY.slice(-4)}`);
    expect(JSON.stringify(created)).not.toContain(TEST_KEY);
    // 库里是密文，不是明文。
    const cipher = await readProviderKeyCipher(db, created.id);
    expect(cipher).not.toBeNull();
    expect(cipher).not.toContain(TEST_KEY);
    expect(await decryptProviderKey(env, cipher!)).toBe(TEST_KEY);
  });

  it("响应体无 apiKey / api_key_cipher / 明文片段（命中 0）", async () => {
    const db = emptyPiDatabase();
    const created = await createPiAiProviderHandler(db, OWNER, {
      name: "p1", baseUrl: "https://api.example.com/v1", modelId: "m1", apiKey: TEST_KEY,
    }, env);
    const body = JSON.stringify({entries: await listPiAiProvidersHandler(db), created});
    expect(body.includes(TEST_KEY)).toBe(false);
    expect(body.includes("api_key_cipher")).toBe(false);
    expect(body.includes("\"apiKey\"")).toBe(false);
  });

  it("更新留空 apiKey 不覆盖原密文；换 key 才重算", async () => {
    const db = emptyPiDatabase();
    const created = await createPiAiProviderHandler(db, OWNER, {
      name: "p1", baseUrl: "https://api.example.com/v1", modelId: "m1", apiKey: TEST_KEY,
    }, env);
    const originalCipher = await readProviderKeyCipher(db, created.id);
    const newKey = "sk-another-key-9999";
    // 只改 name，不留 key。
    await updatePiAiProviderHandler(db, created.id, {name: "renamed"}, env);
    expect(await readProviderKeyCipher(db, created.id)).toBe(originalCipher);
    // 换 key。
    await updatePiAiProviderHandler(db, created.id, {apiKey: newKey}, env);
    const newCipher = await readProviderKeyCipher(db, created.id);
    expect(newCipher).not.toBe(originalCipher);
    expect(await decryptProviderKey(env, newCipher!)).toBe(newKey);
  });

  it("启用缺 key 的行 → 500，状态不变；停用不做校验", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a", {cipher: null});
    await toggleAiProvider(db, "a", false);
    await expectPiError(() => togglePiAiProviderHandler(db, "a", {enabled: true}, env),
      "errors.pi.providerConfigInvalid", 500);
    expect(first(await listAiProviders(db)).enabled).toBe(false);

    // 坏 URL 的停用照样成功。
    await seedProvider(db, "b", {baseUrl: "http://insecure.example.com/v1"});
    expect((await togglePiAiProviderHandler(db, "b", {enabled: false}, env)).enabled).toBe(false);
  });
});

describe("CredentialStore.read（ADR-0082 D3）", () => {
  const env = {UPLOAD_SIGNING_KEY: TEST_KEK};

  it("按 provider 行 id 点查并解密；缺 cipher 返回 undefined", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a");
    const store = createDbCredentialStore(db, env);
    expect(await store.read("a")).toEqual({type: "api_key", key: TEST_KEY});
    expect(await store.read("missing")).toBeUndefined();
    await seedProvider(db, "empty", {cipher: null});
    expect(await store.read("empty")).toBeUndefined();
  });

  it("坏密文 → 抛 providerConfigInvalid（fail-closed，不返回空 key）", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "bad", {cipher: "not-json"});
    const store = createDbCredentialStore(db, env);
    await expect(store.read("bad")).rejects.toMatchObject({
      i18nKey: "errors.pi.providerConfigInvalid", status: 500,
    });
  });
});

describe("buildModels", () => {
  const aiEnv = {AI: {run: async () => ({})}, PI_MODEL_ID: "m-workers", UPLOAD_SIGNING_KEY: TEST_KEK};

  it("provider 是全局配置：别的账号配的行也照样装配", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a", {owner: "someone-else"});
    const models = await buildModels(db, aiEnv as unknown as Env);
    expect(models.getModels().some((model) => model.provider === "a")).toBe(true);
  });

  it("启用的第三方进 registry，停用的不进", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a", {priority: 10});
    await seedProvider(db, "off", {priority: 20, enabled: false});
    const models = await buildModels(db, aiEnv as unknown as Env);
    const ids = models.getModels().map((model) => model.provider);
    expect(ids).toContain("a");
    expect(ids).not.toContain("off");
  });

  it("坏行只跳过该行，Workers AI 与其余行仍装配（不打挂整 registry）", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "good", {priority: 10});
    await seedProvider(db, "bad", {priority: 20, cipher: null});
    const models = await buildModels(db, aiEnv as unknown as Env);
    const ids = models.getModels().map((model) => model.provider);
    expect(ids).toContain("good");
    expect(ids).not.toContain("bad");
  });

  it("名称别名不进请求 ID：Model.name 恒等于 row.modelId", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a");
    await updatePiAiProviderHandler(db, "a", {name: "中文别名"}, aiEnv);
    const models = await buildModels(db, aiEnv as unknown as Env);
    const model = models.getModels().find((entry) => entry.provider === "a");
    expect(model?.name).toBe("m-a");
    expect(model?.name).not.toBe("中文别名");
  });
});

describe("模型下拉与选择校验", () => {
  const env = {PI_MODEL_ID: "m-workers", UPLOAD_SIGNING_KEY: TEST_KEK};

  it("listModelChoices：默认模型 + 启用第三方；缺/坏 cipher 的行被过滤", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a");
    await seedProvider(db, "off", {enabled: false});
    await seedProvider(db, "broken", {cipher: null});

    const choices = await listModelChoices(db, env as unknown as Env);
    expect(choices.map((choice) => choice.provider)).toEqual(["cloudflare", "a"]);
    expect(choices[0]?.isDefault).toBe(true);
    expect(choices[1]?.isDefault).toBe(false);
  });

  it("同一家 3 个模型 → 下拉 3 项、id 互不相同", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "g1");
    await seedProvider(db, "g2");
    await seedProvider(db, "g3");
    const choices = await listModelChoices(db, env as unknown as Env);
    const third = choices.filter((choice) => choice.provider !== "cloudflare");
    expect(third).toHaveLength(3);
    expect(new Set(third.map((choice) => choice.id)).size).toBe(3);
  });

  it("resolveModelChoice：默认模型与启用 provider 通过，未知/不一致/停用被拒", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a");
    await seedProvider(db, "off", {enabled: false});

    await expect(resolveModelChoice(db, env, "cloudflare", "m-workers"))
      .resolves.toEqual({provider: "cloudflare", id: "m-workers"});
    await expect(resolveModelChoice(db, env, "a", "m-a"))
      .resolves.toEqual({provider: "a", id: "m-a"});
    await expect(resolveModelChoice(db, env, "cloudflare", "other"))
      .rejects.toMatchObject({status: 400});
    await expect(resolveModelChoice(db, env, "a", "wrong"))
      .rejects.toMatchObject({status: 400});
    await expect(resolveModelChoice(db, env, "off", "m-off"))
      .rejects.toMatchObject({status: 400});
    await expect(resolveModelChoice(db, env, "missing", "m-x"))
      .rejects.toMatchObject({status: 400});
  });
});

describe("providerDefect / modelTargets", () => {
  const env = {UPLOAD_SIGNING_KEY: TEST_KEK};

  it("缺 cipher、坏 cipher、不安全 URL 都报出缺陷码", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a");
    await seedProvider(db, "empty", {cipher: null});
    await seedProvider(db, "bad", {cipher: "not-json"});
    const row = first(await listAiProviders(db));
    expect(await providerDefect(db, env, row)).toBeNull();
    expect(await providerDefect(db, env, {...row, baseUrl: "http://x/v1"}))
      .toBe("base_url_not_https");
    expect(await providerDefect(db, env, {...row, id: "empty"})).toBe("key_cipher_missing");
    expect(await providerDefect(db, env, {...row, id: "bad"})).toBe("key_cipher_unreadable");
  });

  it("cipherOverride 用于写入期：明文加密后的密文可直接判可用", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a");
    const row = first(await listAiProviders(db));
    const good = (await seedCipher()).cipher;
    expect(await providerDefect(db, env, {
      id: row.id, baseUrl: row.baseUrl, cipherOverride: good,
    })).toBeNull();
    expect(await providerDefect(db, env, {
      id: row.id, baseUrl: row.baseUrl, cipherOverride: null,
    })).toBe("key_cipher_missing");
  });

  it("targets：Workers AI 第 1，其后按 priority/id，停用的不入列", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "b", {priority: 20});
    await seedProvider(db, "a", {priority: 10});
    await seedProvider(db, "off", {priority: 1, enabled: false});
    const targets = await modelTargets(db, {PI_MODEL_ID: "@cf/meta/llama"});
    expect(targets.map((target) => target.modelId)).toEqual([
      "@cf/meta/llama", "m-a", "m-b",
    ]);
    expect(first(targets).providerRowId).toBeNull();
  });

  it("provider 是全局配置：别的账号配的行也进 targets", async () => {
    const db = emptyPiDatabase();
    await seedProvider(db, "a", {owner: "someone-else"});
    const targets = await modelTargets(db, {PI_MODEL_ID: "@cf/meta/llama"});
    expect(targets.map((target) => target.modelId)).toEqual(["@cf/meta/llama", "m-a"]);
  });
});

describe("pickPreferredThirdParty", () => {
  // 纯函数：fetchRow / defectOf 都注入假实现，不碰 D1。
  const workersAiTarget: PiModelTarget = {
    modelId: "@cf/zai-org/glm-4.7-flash", providerRowId: null, label: "workers-ai",
  };
  const goodThird: PiModelTarget = {modelId: "m-good", providerRowId: "p-good", label: "good"};
  const badThird: PiModelTarget = {modelId: "m-bad", providerRowId: "p-bad", label: "bad"};

  const rowOf = (id: string) => ({id, baseUrl: "https://example.com/v1"});

  it("跳过 cipher 缺失的坏行，选中第一个可用第三方", async () => {
    const targets = [workersAiTarget, badThird, goodThird];
    const rows: Record<string, {id: string; baseUrl: string} | null> = {
      "p-bad": rowOf("p-bad"), "p-good": rowOf("p-good"),
    };
    // p-bad 坏（key_cipher_missing），p-good 可用。
    const defectOf = async (row: {id: string}): Promise<PiProviderDefect | null> =>
      row.id === "p-bad" ? "key_cipher_missing" : null;

    const picked = await pickPreferredThirdParty(
      targets,
      async (id) => rows[id] ?? null,
      defectOf,
    );
    expect(picked).toEqual(goodThird);
  });

  it("第三方全坏时返回 null（调用方回落 Workers AI 默认）", async () => {
    const targets = [workersAiTarget, badThird];
    const defectOf = async (): Promise<PiProviderDefect | null> => "key_cipher_missing";

    const picked = await pickPreferredThirdParty(
      targets,
      async (id) => rowOf(id),
      defectOf,
    );
    expect(picked).toBeNull();
  });

  it("没有第三方（只 Workers AI）时返回 null，不选中 primary", async () => {
    const picked = await pickPreferredThirdParty(
      [workersAiTarget],
      async () => null,
      async () => null,
    );
    expect(picked).toBeNull();
  });

  it("行查不到（fetchRow 返回 null）时跳过该候选", async () => {
    const targets = [workersAiTarget, badThird, goodThird];
    const defectOf = async (): Promise<PiProviderDefect | null> => null;

    const picked = await pickPreferredThirdParty(
      targets,
      async (id) => (id === "p-bad" ? null : rowOf(id)), // p-bad 行丢失
      defectOf,
    );
    expect(picked).toEqual(goodThird);
  });
});
