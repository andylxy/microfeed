import {env} from "cloudflare:workers";
import {afterEach, describe, expect, it} from "vitest";

import {
  createPiAiProviderHandler,
  deletePiAiProviderHandler,
  listPiAiProvidersHandler,
  togglePiAiProviderHandler,
  updatePiAiProviderHandler,
} from "@/server/pi/handlers";
import type {PiDb} from "@/server/pi/types";

/**
 * AI 提供商 5 个处理函数的真实 D1 往返（T06 / D7）。
 *
 * 覆盖迁移 0205 建出来的 `pi_ai_provider` 本身：单测里的 `pi-sqlite-db` 是手搭的
 * `node:sqlite` 替身，列默认值、NOT NULL、`deleted_at` 过滤这些只有真 D1 才能证。
 *
 * `env` 用一个普通对象代替：处理函数只读 `env[api_key_ref]`（Secret 名 → 值），
 * 不需要真的绑 Secrets。
 */

const db = env.FEED_DB as unknown as PiDb;
const OWNER = "pi-prov-owner";
const OTHER = "pi-prov-other";
const SECRET_ENV = {PI_TEST_KEY: "sk-from-secret"};

/** 每个用例自己清场，避免真库里留下脏行影响别的用例。 */
afterEach(async () => {
  await db.prepare("DELETE FROM pi_ai_provider WHERE owner_user_id IN (?, ?)")
    .bind(OWNER, OTHER).run();
});

const BASE = {
  name: "深寻",
  baseUrl: "https://api.example.com/v1",
  modelId: "deepseek-chat",
  apiKeyRef: "PI_TEST_KEY",
};

describe("pi_ai_provider over the real D1", () => {
  it("新建 → 列表可见，字段与默认值都对", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, SECRET_ENV);
    expect(created).toMatchObject({
      name: BASE.name,
      baseUrl: BASE.baseUrl,
      modelId: BASE.modelId,
      apiType: "openai-completions",
      apiKeyRef: "PI_TEST_KEY",
      priority: 100,
      enabled: true,
      lastError: null,
    });
    expect((await listPiAiProvidersHandler(db, OWNER)).entries).toHaveLength(1);
  });

  it("D1 里存的是 Secret 名，明文密钥 0 处落库", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, SECRET_ENV);
    const row = await db.prepare(
      "SELECT * FROM pi_ai_provider WHERE id = ?",
    ).bind(created.id).first() as Record<string, unknown> | null;
    expect(row?.api_key_ref).toBe("PI_TEST_KEY");
    // 整行序列化后不该出现 Secret 的值。
    expect(JSON.stringify(row)).not.toContain("sk-from-secret");
  });

  it("只传 name 的更新不动其它字段", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, SECRET_ENV);
    const updated = await updatePiAiProviderHandler(
      db, OWNER, created.id, {name: "改名后", priority: 5}, SECRET_ENV,
    );
    expect(updated).toMatchObject({
      name: "改名后",
      priority: 5,
      baseUrl: BASE.baseUrl,
      modelId: BASE.modelId,
      apiKeyRef: "PI_TEST_KEY",
      enabled: true,
    });
  });

  it("启停开关往返", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, SECRET_ENV);
    const off = await togglePiAiProviderHandler(db, OWNER, created.id, {enabled: false}, SECRET_ENV);
    expect(off.enabled).toBe(false);
    const on = await togglePiAiProviderHandler(db, OWNER, created.id, {enabled: true}, SECRET_ENV);
    expect(on.enabled).toBe(true);
  });

  it("软删后列表为空，行留在表里且 Secret 名未被动过", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, SECRET_ENV);
    expect(await deletePiAiProviderHandler(db, OWNER, created.id)).toEqual({deleted: true});
    expect((await listPiAiProvidersHandler(db, OWNER)).entries).toHaveLength(0);
    const row = await db.prepare(
      "SELECT api_key_ref, enabled, deleted_at FROM pi_ai_provider WHERE id = ?",
    ).bind(created.id).first() as {api_key_ref: string; enabled: number; deleted_at: string | null};
    expect(row.api_key_ref).toBe("PI_TEST_KEY");
    expect(row.enabled).toBe(0);
    expect(row.deleted_at).not.toBeNull();
  });

  it("跨账号隔离：另一个 owner 看不到、也改不动", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, SECRET_ENV);
    expect((await listPiAiProvidersHandler(db, OTHER)).entries).toHaveLength(0);
    await expect(
      updatePiAiProviderHandler(db, OTHER, created.id, {name: "偷改"}, SECRET_ENV),
    ).rejects.toMatchObject({status: 404, i18nKey: "errors.pi.notFound"});
    await expect(
      deletePiAiProviderHandler(db, OTHER, created.id),
    ).rejects.toMatchObject({status: 404});
  });

  it("多传明文密钥字段 → 400，且 0 行落库", async () => {
    await expect(
      createPiAiProviderHandler(db, OWNER, {...BASE, apiKey: "sk-live"}, SECRET_ENV),
    ).rejects.toMatchObject({status: 400, i18nKey: "errors.pi.providerConfigInvalid"});
    expect((await listPiAiProvidersHandler(db, OWNER)).entries).toHaveLength(0);
  });

  it("内网 base_url → 400，公网 https 通过", async () => {
    await expect(
      createPiAiProviderHandler(db, OWNER, {...BASE, baseUrl: "https://169.254.169.254/"}, SECRET_ENV),
    ).rejects.toMatchObject({status: 400});
    await expect(
      createPiAiProviderHandler(db, OWNER, {...BASE, baseUrl: "https://localhost./v1"}, SECRET_ENV),
    ).rejects.toMatchObject({status: 400});
  });

  it("停用一条 base_url 已坏的旧行仍成功（不被自己锁死）", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, SECRET_ENV);
    // 绕过写入校验直接改坏，模拟迁移/人工 SQL 写进来的旧数据。
    await db.prepare("UPDATE pi_ai_provider SET base_url = ? WHERE id = ?")
      .bind("http://insecure.example.com/v1", created.id).run();
    const off = await togglePiAiProviderHandler(db, OWNER, created.id, {enabled: false}, SECRET_ENV);
    expect(off.enabled).toBe(false);
  });
});
