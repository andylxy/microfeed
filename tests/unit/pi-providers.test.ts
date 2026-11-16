/**
 * AI 提供商（D7）的校验与失败切换（T06）。
 *
 * 钉住四件容易退化的行为：
 * 1. `base_url` 只放 https，且内网/回环/链路本地一律拒（SSRF 入口）；
 * 2. `isRetryable` 三档分类：429/5xx/超时切，400/401/403 不切，未知不切；
 * 3. `callWithFallback` 按 priority 顺序走、可切错误继续、不可切立即抛、全失败 502；
 * 4. 写端点拒明文密钥字段（strict schema），启用态缺 Secret 返 500。
 */

import {describe, expect, it, vi} from "vitest";

import {AppError} from "@/shared/errors";
import {piAiProviderCreateSchema, isSafePiProviderUrl} from "@/shared/Pi";
import {
  callWithFallback,
  isRetryable,
  modelTargets,
  providerRowProblem,
  type PiModelLookup,
} from "@/server/pi/providers";
import {
  createPiAiProviderHandler,
  listPiAiProvidersHandler,
  togglePiAiProviderHandler,
} from "@/server/pi/handlers";
import {
  createAiProvider,
  listAiProviders,
  recordAiProviderError,
  toggleAiProvider,
  deleteAiProvider,
} from "@/server/pi/store";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";

function seedProvider(
  db: PiSqliteDb,
  id: string,
  overrides: {priority?: number; enabled?: boolean; baseUrl?: string} = {},
): void {
  const now = "2026-11-17 03:00:00";
  db.database.prepare(
    "INSERT INTO pi_ai_provider (id, owner_user_id, name, base_url, model_id, api_type, api_key_ref, priority, enabled, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    id, OWNER, `p-${id}`, overrides.baseUrl ?? "https://api.example.com/v1", `m-${id}`,
    "openai-completions", "PI_TEST_KEY", overrides.priority ?? 100,
    overrides.enabled === false ? 0 : 1, now, now,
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

async function expectPiError(
  run: () => Promise<unknown>,
  key: string,
  status: number,
): Promise<void> {
  const error = await run().then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).i18nKey).toBe(key);
  expect((error as AppError).status).toBe(status);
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
      "https://localhost/v1",
      "https://127.0.0.1/v1",
      "https://127.0.0.8/v1",
      "https://[::1]/v1",
      "https://10.1.2.3/v1",
      "https://172.16.0.1/v1",
      "https://172.31.255.255/v1",
      "https://192.168.1.1/v1",
      "https://169.254.169.254/latest/meta-data",
      "https://internal.local/v1",
    ]) {
      expect(isSafePiProviderUrl(url), url).toBe(false);
    }
  });

  it("带凭据的 URL 拒绝（密钥会进请求行与日志）", () => {
    expect(isSafePiProviderUrl("https://user:pass@api.example.com/v1")).toBe(false);
  });
});

describe("piAiProviderCreateSchema", () => {
  it("拒收任何形如密钥的额外字段", () => {
    const base = {
      name: "p1",
      baseUrl: "https://api.example.com/v1",
      modelId: "m1",
      apiKeyRef: "PI_TEST_KEY",
    };
    expect(piAiProviderCreateSchema.safeParse(base).success).toBe(true);
    for (const extra of [{apiKey: "sk-live"}, {secret: "sk-live"}, {key: "sk-live"}]) {
      expect(piAiProviderCreateSchema.safeParse({...base, ...extra}).success).toBe(false);
    }
  });

  it("apiKeyRef 必须是 Secret 名形状，真实密钥不通过", () => {
    const base = {
      name: "p1",
      baseUrl: "https://api.example.com/v1",
      modelId: "m1",
    };
    expect(piAiProviderCreateSchema.safeParse({...base, apiKeyRef: "PI_OPENAI_KEY"}).success).toBe(true);
    expect(piAiProviderCreateSchema.safeParse({...base, apiKeyRef: "sk-live-abc123"}).success).toBe(false);
    expect(piAiProviderCreateSchema.safeParse({...base, apiKeyRef: "lower_case"}).success).toBe(false);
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
    seedProvider(db, "a");
    const invoke = vi.fn(async (model: {id: string}) => `ok-${model.id}`);
    const result = await callWithFallback({
      db,
      ownerUserId: OWNER,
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
    seedProvider(db, "a");
    seedProvider(db, "b", {priority: 200});
    const invoke = vi.fn(async (model: {provider: string}) => {
      if (model.provider === "a") throw httpError(429);
      return "ok-b";
    });
    const result = await callWithFallback({
      db,
      ownerUserId: OWNER,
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
    seedProvider(db, "a");
    const invoke = vi.fn(async () => {
      throw httpError(401);
    });
    await expect(callWithFallback({
      db,
      ownerUserId: OWNER,
      models: registryOf([{id: "m-a", provider: "a"}, {id: "m-b", provider: "b"}]),
      targets: [
        {modelId: "m-a", providerRowId: "a", label: "a"},
        {modelId: "m-b", providerRowId: "b", label: "b"},
      ],
      invoke,
    })).rejects.toMatchObject({status: 401});
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("全部可切错误都失败 → 502 allProvidersFailed，reason 带每家", async () => {
    const db = emptyPiDatabase();
    seedProvider(db, "a");
    seedProvider(db, "b", {priority: 200});
    await expectPiError(() => callWithFallback({
      db,
      ownerUserId: OWNER,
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
    seedProvider(db, "b");
    const result = await callWithFallback({
      db,
      ownerUserId: OWNER,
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
    seedProvider(db, "z", {priority: 10});
    seedProvider(db, "a", {priority: 10});
    seedProvider(db, "m", {priority: 50, enabled: false});

    expect((await listAiProviders(db, OWNER)).map((row) => row.id)).toEqual(["a", "z", "m"]);
    expect((await listAiProviders(db, OWNER, {enabledOnly: true})).map((row) => row.id))
      .toEqual(["a", "z"]);
  });

  it("软删后不在列表里，Secret 名不被动过", async () => {
    const db = emptyPiDatabase();
    const created = await createAiProvider(db, OWNER, "p1", {
      name: "p1",
      baseUrl: "https://api.example.com/v1",
      modelId: "m1",
      apiKeyRef: "PI_TEST_KEY",
    });
    expect(await deleteAiProvider(db, OWNER, created.id)).toBe(true);
    expect(await listAiProviders(db, OWNER)).toHaveLength(0);
    const row = db.database.prepare(
      "SELECT api_key_ref, deleted_at FROM pi_ai_provider WHERE id = 'p1'",
    ).get() as {api_key_ref: string; deleted_at: string | null};
    expect(row.api_key_ref).toBe("PI_TEST_KEY");
    expect(row.deleted_at).not.toBeNull();
  });

  it("toggle 0 行 = 不存在；recordAiProviderError 写 last_error", async () => {
    const db = emptyPiDatabase();
    seedProvider(db, "a");
    expect(await toggleAiProvider(db, OWNER, "missing", true)).toBe(false);
    expect(await toggleAiProvider(db, OWNER, "a", false)).toBe(true);
    expect(first(await listAiProviders(db, OWNER)).enabled).toBe(false);
    await recordAiProviderError(db, OWNER, "a", "429 rate limited");
    expect(first(await listAiProviders(db, OWNER)).lastError).toBe("429 rate limited");
  });
});

describe("provider handlers", () => {
  const env = {PI_TEST_KEY: "sk-from-secret"};

  it("明文密钥字段 → 400 providerConfigInvalid", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => createPiAiProviderHandler(db, OWNER, {
      name: "p1",
      baseUrl: "https://api.example.com/v1",
      modelId: "m1",
      apiKeyRef: "PI_TEST_KEY",
      apiKey: "sk-live",
    }, env), "errors.pi.providerConfigInvalid", 400);
    expect(await listPiAiProvidersHandler(db, OWNER)).toEqual({entries: []});
  });

  it("http 的 base_url → 400", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => createPiAiProviderHandler(db, OWNER, {
      name: "p1",
      baseUrl: "http://api.example.com/v1",
      modelId: "m1",
      apiKeyRef: "PI_TEST_KEY",
    }, env), "errors.pi.providerConfigInvalid", 400);
  });

  it("内网 hostname → 400", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => createPiAiProviderHandler(db, OWNER, {
      name: "p1",
      baseUrl: "https://192.168.1.10/v1",
      modelId: "m1",
      apiKeyRef: "PI_TEST_KEY",
    }, env), "errors.pi.providerConfigInvalid", 400);
  });

  it("启用态缺 Secret → 500；有 Secret → 201 并落库", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => createPiAiProviderHandler(db, OWNER, {
      name: "p1",
      baseUrl: "https://api.example.com/v1",
      modelId: "m1",
      apiKeyRef: "PI_MISSING_KEY",
    }, env), "errors.pi.providerConfigInvalid", 500);

    const created = await createPiAiProviderHandler(db, OWNER, {
      name: "p1",
      baseUrl: "https://api.example.com/v1",
      modelId: "m1",
      apiKeyRef: "PI_TEST_KEY",
    }, env);
    expect(created.apiKeyRef).toBe("PI_TEST_KEY");
    expect((await listPiAiProvidersHandler(db, OWNER)).entries).toHaveLength(1);
  });

  it("启用缺 Secret 的 provider → 500，且状态不变", async () => {
    const db = emptyPiDatabase();
    seedProvider(db, "a");
    db.database.prepare("UPDATE pi_ai_provider SET enabled = 0 WHERE id = 'a'").run();
    await expectPiError(() => togglePiAiProviderHandler(db, OWNER, "a", {enabled: true}, {}),
      "errors.pi.providerConfigInvalid", 500);
    expect(first(await listAiProviders(db, OWNER)).enabled).toBe(false);
  });
});

describe("providerRowProblem / modelTargets", () => {
  it("缺 Secret 与不安全 URL 都报出问题", async () => {
    const db = emptyPiDatabase();
    seedProvider(db, "a");
    const row = first(await listAiProviders(db, OWNER));
    expect(providerRowProblem({PI_TEST_KEY: "v"}, row)).toBeNull();
    expect(providerRowProblem({}, row)).toContain("PI_TEST_KEY");
    expect(providerRowProblem({PI_TEST_KEY: "v"}, {...row, baseUrl: "http://x/v1"}))
      .toContain("https");
  });

  it("targets：Workers AI 第 1，其后按 priority/id，停用的不入列", async () => {
    const db = emptyPiDatabase();
    seedProvider(db, "b", {priority: 20});
    seedProvider(db, "a", {priority: 10});
    seedProvider(db, "off", {priority: 1, enabled: false});
    const targets = await modelTargets(db, {PI_MODEL_ID: "@cf/meta/llama"}, OWNER);
    expect(targets.map((target) => target.modelId)).toEqual([
      "@cf/meta/llama", "m-a", "m-b",
    ]);
    expect(first(targets).providerRowId).toBeNull();
  });

  it("ownerUserId 为空（DO 未固化账号）时只有 Workers AI", async () => {
    const db = emptyPiDatabase();
    seedProvider(db, "a");
    const targets = await modelTargets(db, {PI_MODEL_ID: "@cf/meta/llama"}, "");
    expect(targets).toHaveLength(1);
  });
});
