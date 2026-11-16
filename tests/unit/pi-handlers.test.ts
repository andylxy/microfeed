/**
 * handler 层的错误键与守卫（方案 §12）。
 *
 * handler 是 ajax 端点唯一的业务闸门（`middleware.ts` 对 ajax 直接放行，30 个文件
 * 48 个 handler 各自 `requireRbac`），所以每个错误键对应一个真实可触发的输入：
 * 键写错或 status 写错，前端只会看到一句不可读的消息。断言一律看
 * `AppError.i18nKey` + `status`，不看翻译后的 message。
 */

import {describe, expect, it} from "vitest";

import {AppError} from "@/shared/errors";
import {PI_ERRORS} from "@/server/pi/errors";
import {createFact, createNote, createPiSession, getFact} from "@/server/pi/store";
import {
  correctPiFactHandler,
  createPiAiProviderHandler,
  createPiNoteHandler,
  createPiRuleHandler,
  deletePiSessionHandler,
  getPiSessionHandler,
  getPiUsageHandler,
  listPiActionLogsHandler,
  purgePiNoteHandler,
  purgePiSessionHandler,
  searchPiFactsHandler,
  submitPiFactReviewHandler,
  togglePiAiProviderHandler,
  updatePiSessionHandler,
} from "@/server/pi/handlers";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";
const OTHER = "u2";

let sequence = 0;
function nextId(prefix = "x"): string {
  sequence += 1;
  return `${prefix}${String(sequence).padStart(10, "0")}`;
}

/** 断言抛出的是指定 `AppError`（i18nKey + status 双双核对）。 */
async function expectPiError(
  run: () => Promise<unknown>,
  key: string,
  status: number,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).i18nKey).toBe(key);
    expect((error as AppError).status).toBe(status);
    return;
  }
  throw new Error(`预期抛出 ${key}，实际没有抛错`);
}

function seedSession(db: PiSqliteDb, title = "会话") {
  return createPiSession(db, OWNER, nextId("s"), {title}, 1_700_000_000_000, "m1");
}

describe("invalidInput（400）", () => {
  it("会话标题超长 → 400", async () => {
    const db = emptyPiDatabase();
    await expectPiError(
      () => createPiNoteHandler(db, OWNER, {title: "x".repeat(201)}),
      PI_ERRORS.invalidInput, 400,
    );
  });

  it("空 id → 400（先判 id 再查库）", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => getPiSessionHandler(db, OWNER, ""), PI_ERRORS.invalidInput, 400);
    await expectPiError(() => deletePiSessionHandler(db, OWNER, ""), PI_ERRORS.invalidInput, 400);
    await expectPiError(() => purgePiSessionHandler(db, OWNER, ""), PI_ERRORS.invalidInput, 400);
  });

  it("会话 update 传空对象 → 400（没有要改的字段）", async () => {
    const db = emptyPiDatabase();
    const session = await seedSession(db);
    await expectPiError(
      () => updatePiSessionHandler(db, OWNER, session.id, {}),
      PI_ERRORS.invalidInput, 400,
    );
  });

  it("记忆检索空串 / 纯空白 → 400（不许把全库当结果返回）", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => searchPiFactsHandler(db, OWNER, ""), PI_ERRORS.invalidInput, 400);
    await expectPiError(() => searchPiFactsHandler(db, OWNER, "   "), PI_ERRORS.invalidInput, 400);
  });

  it("规则 schedule_spec 非法 → 400（不建一条永不触发的规则）", async () => {
    const db = emptyPiDatabase();
    await expectPiError(
      () => createPiRuleHandler(db, OWNER, {name: "规则", scheduleSpec: "hourly:1"}),
      PI_ERRORS.invalidInput, 400,
    );
  });

  it("审计查询的非法 flag / source 按 400 拒（不静默当成不筛）", async () => {
    const db = emptyPiDatabase();
    await expectPiError(
      () => listPiActionLogsHandler(db, OWNER, {flag: "not-a-flag"}),
      PI_ERRORS.invalidInput, 400,
    );
    await expectPiError(
      () => listPiActionLogsHandler(db, OWNER, {source: "robot"}),
      PI_ERRORS.invalidInput, 400,
    );
  });
});

describe("notFound（404）", () => {
  it("会话不存在 → 404", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => getPiSessionHandler(db, OWNER, "nope"), PI_ERRORS.notFound, 404);
  });

  it("软删不存在的会话 → 404（靠 changes 判定，不是恒 true）", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => deletePiSessionHandler(db, OWNER, "nope"), PI_ERRORS.notFound, 404);
  });

  it("跨账号读别人的会话 → 404（不是 403，避免泄露存在性）", async () => {
    const db = emptyPiDatabase();
    const session = await seedSession(db);
    await expectPiError(() => getPiSessionHandler(db, OTHER, session.id), PI_ERRORS.notFound, 404);
    await expectPiError(() => deletePiSessionHandler(db, OTHER, session.id), PI_ERRORS.notFound, 404);
  });

  it("纠错不存在的事实 → 404", async () => {
    const db = emptyPiDatabase();
    await expectPiError(
      () => correctPiFactHandler(db, OWNER, {factId: "nope", content: "新"}),
      PI_ERRORS.notFound, 404,
    );
  });

  it("评审引用了不存在的事实 → 404", async () => {
    const db = emptyPiDatabase();
    const fact = await createFact(db, OWNER, nextId("f"), {content: "存在"});
    await expectPiError(
      () => submitPiFactReviewHandler(db, OWNER, {
        factId: fact.id, otherId: "missing", relationship: "contradiction",
      }),
      PI_ERRORS.notFound, 404,
    );
  });
});

describe("purgeNeedsDelete（409）", () => {
  it("会话未软删就物删 → 409", async () => {
    const db = emptyPiDatabase();
    const session = await seedSession(db);
    await expectPiError(
      () => purgePiSessionHandler(db, OWNER, session.id),
      PI_ERRORS.purgeNeedsDelete, 409,
    );
  });

  it("笔记未软删就物删 → 409", async () => {
    const db = emptyPiDatabase();
    const note = await createNote(db, OWNER, nextId("n"), {title: "笔记"});
    await expectPiError(
      () => purgePiNoteHandler(db, OWNER, note.id),
      PI_ERRORS.purgeNeedsDelete, 409,
    );
  });
});

describe("ruleConflict（409）", () => {
  it("对已退役的事实再纠错 → 409", async () => {
    const db = emptyPiDatabase();
    const fact = await createFact(db, OWNER, nextId("f"), {content: "旧"});
    await correctPiFactHandler(db, OWNER, {factId: fact.id, content: "新一版"});

    await expectPiError(
      () => correctPiFactHandler(db, OWNER, {factId: fact.id, content: "又改"}),
      PI_ERRORS.ruleConflict, 409,
    );
  });

  it("重复处理同一条评审 → 409（exactly-once）", async () => {
    const db = emptyPiDatabase();
    const a = await createFact(db, OWNER, nextId("f"), {content: "A"});
    const b = await createFact(db, OWNER, nextId("f"), {content: "B"});
    const created = await submitPiFactReviewHandler(db, OWNER, {
      factId: a.id, otherId: b.id, relationship: "contradiction",
    });
    const reviewId = (created as {id: string}).id;

    await submitPiFactReviewHandler(db, OWNER, {reviewId, resolution: "dismiss"});
    await expectPiError(
      () => submitPiFactReviewHandler(db, OWNER, {reviewId, resolution: "dismiss"}),
      PI_ERRORS.pendingActionExpired, 409,
    );
  });
});

describe("usageMissing（404）", () => {
  it("整个 7 天窗口都没有用量记录 → 404", async () => {
    const db = emptyPiDatabase();
    await expectPiError(() => getPiUsageHandler(db, OWNER), PI_ERRORS.usageMissing, 404);
  });
});

describe("providerConfigInvalid", () => {
  const valid = {
    name: "自建",
    baseUrl: "https://api.example.com/v1",
    modelId: "gpt-x",
    apiType: "openai-completions" as const,
    apiKeyRef: "PI_KEY_EXAMPLE",
    priority: 10,
  };

  it("base_url 是 http（非 https）→ 400", async () => {
    const db = emptyPiDatabase();
    await expectPiError(
      () => createPiAiProviderHandler(db, OWNER, {...valid, baseUrl: "http://api.example.com"}, {}),
      PI_ERRORS.providerConfigInvalid, 400,
    );
  });

  it("base_url 指向内网 → 400（SSRF 防线）", async () => {
    const db = emptyPiDatabase();
    for (const baseUrl of ["https://localhost/v1", "https://192.168.1.1/v1", "https://169.254.169.254/latest"]) {
      await expectPiError(
        () => createPiAiProviderHandler(db, OWNER, {...valid, baseUrl}, {}),
        PI_ERRORS.providerConfigInvalid, 400,
      );
    }
  });

  it("启用态但 Secret 未配置 → 500（请求合法，缺的是部署配置）", async () => {
    const db = emptyPiDatabase();
    await expectPiError(
      () => createPiAiProviderHandler(db, OWNER, {...valid, enabled: true}, {}),
      PI_ERRORS.providerConfigInvalid, 500,
    );
  });

  it("停用态且 Secret 未配置 → 允许建（先存配置，稍后配 Secret）", async () => {
    const db = emptyPiDatabase();
    const created = await createPiAiProviderHandler(db, OWNER, {...valid, enabled: false}, {});
    expect(created.enabled).toBe(false);
  });

  it("Secret 已配置 → 建成功；切到启用态需要 Secret 存在", async () => {
    const db = emptyPiDatabase();
    const env = {PI_KEY_EXAMPLE: "sk-test"};
    const created = await createPiAiProviderHandler(db, OWNER, {...valid, enabled: true}, env);
    expect(created.enabled).toBe(true);

    // 换成没配 Secret 的引用后启用 → 500
    await expectPiError(
      () => togglePiAiProviderHandler(db, OWNER, created.id, {enabled: true}, {}),
      PI_ERRORS.providerConfigInvalid, 500,
    );
  });

  it("多传明文密钥字段 → 400（strict schema 直接拒，不静默丢弃）", async () => {
    const db = emptyPiDatabase();
    await expectPiError(
      () => createPiAiProviderHandler(db, OWNER, {...valid, apiKey: "sk-leak"}, {PI_KEY_EXAMPLE: "x"}),
      PI_ERRORS.providerConfigInvalid, 400,
    );
    await expectPiError(
      () => createPiAiProviderHandler(db, OWNER, {...valid, secret: "sk-leak"}, {PI_KEY_EXAMPLE: "x"}),
      PI_ERRORS.providerConfigInvalid, 400,
    );
  });
});

describe("成功路径的返回值形状", () => {
  it("会话列表包在 entries 里（端点直接 JSON 化）", async () => {
    const db = emptyPiDatabase();
    await seedSession(db, "标题");
    const {listPiSessionsHandler} = await import("@/server/pi/handlers");
    const result = await listPiSessionsHandler(db, OWNER);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]?.title).toBe("标题");
  });

  it("纠错成功后旧行变 historical、新行 active", async () => {
    const db = emptyPiDatabase();
    const fact = await createFact(db, OWNER, nextId("f"), {content: "旧"});
    const fresh = await correctPiFactHandler(db, OWNER, {factId: fact.id, content: "新"});

    expect((await getFact(db, OWNER, fact.id))?.status).toBe("historical");
    expect((await getFact(db, OWNER, fresh.id))?.status).toBe("active");
  });
});
