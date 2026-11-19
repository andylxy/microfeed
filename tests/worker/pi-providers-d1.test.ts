import {env} from "cloudflare:workers";
import {afterEach, describe, expect, it} from "vitest";

import {
  createPiAiProviderHandler,
  deletePiAiProviderHandler,
  listPiAiProvidersHandler,
  togglePiAiProviderHandler,
  updatePiAiProviderHandler,
} from "@/server/pi/handlers";
import {decryptProviderKey} from "@/server/pi/key-crypto";
import type {PiDb} from "@/server/pi/types";

/**
 * AI 提供商 5 个处理函数在真实 D1 上的往返（T06 / D7 / ADR-0082）。
 *
 * 覆盖迁移 0205 + 0208 建出来的 `pi_ai_provider`：密文列、hint、默认值只有
 * 真 D1 才能证。密钥加密存 `api_key_cipher`，响应只回 `api_key_hint` 末四位。
 *
 * `env` 用普通对象代替，只提供 KEK（`UPLOAD_SIGNING_KEY`）；处理函数不再读
 * Secret 名，也不真绑任何 Secrets。
 */

const db = env.FEED_DB as unknown as PiDb;
const OWNER = "pi-prov-owner";
const OTHER = "pi-prov-other";
const KEK_ENV = {UPLOAD_SIGNING_KEY: "test-upload-signing-key"};
const TEST_KEY = "sk-from-request-1234";

/** 每个用例自己清场，避免真库里留下脏行影响别的用例。 */
afterEach(async () => {
  await db.prepare("DELETE FROM pi_ai_provider WHERE owner_user_id IN (?, ?)")
    .bind(OWNER, OTHER).run();
});

const BASE = {
  name: "深寻",
  baseUrl: "https://api.example.com/v1",
  modelId: "deepseek-chat",
  apiKey: TEST_KEY,
};

describe("pi_ai_provider over the real D1", () => {
  it("新建 → 列表可见，字段与默认值都对", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, KEK_ENV);
    expect(created).toMatchObject({
      name: BASE.name,
      baseUrl: BASE.baseUrl,
      modelId: BASE.modelId,
      apiType: "openai-completions",
      apiKeyHint: "…1234",
      priority: 100,
      enabled: true,
      lastError: null,
    });
    expect((await listPiAiProvidersHandler(db)).entries.some((entry) => entry.id === created.id))
      .toBe(true);
  });

  it("D1 里存的是密文，明文密钥 0 处落库", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, KEK_ENV);
    const row = await db.prepare(
      "SELECT * FROM pi_ai_provider WHERE id = ?",
    ).bind(created.id).first() as Record<string, unknown> | null;
    expect(row?.api_key_hint).toBe("…1234");
    const cipher = row?.api_key_cipher as string;
    expect(cipher).toBeTruthy();
    // 整行序列化后不该出现明文，密文能解回原文。
    expect(JSON.stringify(row)).not.toContain(TEST_KEY);
    expect(await decryptProviderKey(KEK_ENV, cipher)).toBe(TEST_KEY);
  });

  it("只传 name 的更新不动其它字段与密文", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, KEK_ENV);
    const before = await db.prepare("SELECT api_key_cipher FROM pi_ai_provider WHERE id = ?")
      .bind(created.id).first() as {api_key_cipher: string};
    const updated = await updatePiAiProviderHandler(
      db, created.id, {name: "改名后", priority: 5}, KEK_ENV,
    );
    expect(updated).toMatchObject({
      name: "改名后",
      priority: 5,
      baseUrl: BASE.baseUrl,
      modelId: BASE.modelId,
      enabled: true,
    });
    const after = await db.prepare("SELECT api_key_cipher FROM pi_ai_provider WHERE id = ?")
      .bind(created.id).first() as {api_key_cipher: string};
    expect(after.api_key_cipher).toBe(before.api_key_cipher);
  });

  it("启停开关往返", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, KEK_ENV);
    const off = await togglePiAiProviderHandler(db, created.id, {enabled: false}, KEK_ENV);
    expect(off.enabled).toBe(false);
    const on = await togglePiAiProviderHandler(db, created.id, {enabled: true}, KEK_ENV);
    expect(on.enabled).toBe(true);
  });

  it("物理删后列表为空，行与密文都从表里消失", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, KEK_ENV);
    expect(await deletePiAiProviderHandler(db, created.id)).toEqual({deleted: true});
    expect((await listPiAiProvidersHandler(db)).entries.some((entry) => entry.id === created.id))
      .toBe(false);
    const row = await db.prepare(
      "SELECT id FROM pi_ai_provider WHERE id = ?",
    ).bind(created.id).first();
    expect(row).toBeNull();
  });

  it("全局共享：provider 是全站配置，另一个管理员也能看到并修改", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, KEK_ENV);
    expect((await listPiAiProvidersHandler(db)).entries.map((entry) => entry.id))
      .toContain(created.id);
    const renamed = await updatePiAiProviderHandler(
      db, created.id, {name: "别人改的名"}, KEK_ENV,
    );
    expect(renamed.name).toBe("别人改的名");
    expect(await deletePiAiProviderHandler(db, created.id)).toEqual({deleted: true});
  });

  it("启用态缺 apiKey → 400/500，0 行落库", async () => {
    // 完全不传 key：schema 通过，但启用态缺 key → 500。
    await expect(
      createPiAiProviderHandler(db, OWNER, {
        name: BASE.name, baseUrl: BASE.baseUrl, modelId: BASE.modelId,
      }, KEK_ENV),
    ).rejects.toMatchObject({status: 500, i18nKey: "errors.pi.providerConfigInvalid"});
    expect((await listPiAiProvidersHandler(db)).entries.some(
      (entry) => entry.baseUrl === BASE.baseUrl && entry.modelId === BASE.modelId,
    )).toBe(false);
  });

  it("内网 base_url → 400，公网 https 通过", async () => {
    await expect(
      createPiAiProviderHandler(db, OWNER, {...BASE, baseUrl: "https://169.254.169.254/"}, KEK_ENV),
    ).rejects.toMatchObject({status: 400});
    await expect(
      createPiAiProviderHandler(db, OWNER, {...BASE, baseUrl: "https://localhost./v1"}, KEK_ENV),
    ).rejects.toMatchObject({status: 400});
  });

  it("停用一条 base_url 已坏的旧行仍成功（不被自己锁死）", async () => {
    const created = await createPiAiProviderHandler(db, OWNER, BASE, KEK_ENV);
    await db.prepare("UPDATE pi_ai_provider SET base_url = ? WHERE id = ?")
      .bind("http://insecure.example.com/v1", created.id).run();
    const off = await togglePiAiProviderHandler(db, created.id, {enabled: false}, KEK_ENV);
    expect(off.enabled).toBe(false);
  });
});
