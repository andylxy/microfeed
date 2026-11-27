import {env} from "cloudflare:workers";
import {afterEach, beforeAll, describe, expect, it} from "vitest";

import {
  cancelPiPendingActionHandler,
  completePiTaskHandler,
  confirmPiPendingActionHandler,
  correctPiFactHandler,
  createPiFactHandler,
  createPiNoteHandler,
  createPiProjectHandler,
  createPiRuleHandler,
  createPiSessionHandler,
  createPiTaskHandler,
  deletePiFactHandler,
  deletePiNoteHandler,
  deletePiProjectHandler,
  deletePiSessionHandler,
  getPiFactHandler,
  getPiNoteHandler,
  getPiProjectHandler,
  getPiRuleHandler,
  getPiSessionHandler,
  getPiUsageHandler,
  listPiActionLogsHandler,
  overwritePiNoteHandler,
  listPiFactsHandler,
  listPiPendingActionsHandler,
  listPiProjectsHandler,
  listPiSessionsHandler,
  searchPiFactsHandler,
  searchPiNotesHandler,
  submitPiFactReviewHandler,
  updatePiNoteHandler,
  updatePiProjectHandler,
  updatePiRuleHandler,
} from "@/server/pi/handlers";
import {proposeRuleChange} from "@/server/pi/pending-actions";
import {PI_ERRORS} from "@/server/pi/errors";
import {PI_NOTE_CONTENT_MAX, PI_RULE_ACTION_TOOL, type PiFactReview} from "@/shared/Pi";
import {CREATE_PI_FTS_INDEX_SQL} from "@/shared/ItemSearchSql";
import {randomShortUUID} from "@/shared/StringUtils";
import type {PiDb} from "@/server/pi/types";
import {expectPiError} from "../unit/support/pi-errors";

/**
 * T02–T05 处理函数的真实 D1 往返（第二轮评审补）。
 *
 * 单测里的 `pi-sqlite-db` 是手搭替身，FTS5 MATCH、触发器同步、UNIQUE 约束、
 * 列默认值这些只有真 D1 才能证。覆盖面按「每张表的主链路 + 一条错误路径」取，
 * 不重复单测已覆盖的分支矩阵。
 */

const db = env.FEED_DB as unknown as PiDb;
const OWNER = "pi-endpoint-owner";
const OTHER = "pi-endpoint-other";

/** 每个用例自己清场，避免真库里留下脏行影响别的用例。
 *  `pi_rule_run` 是例外：它按 `rule_id` 关联、没有 owner 列，从本账号的规则派生删除。
 *  `beforeAll` 兜底清一次：前一次运行在 afterEach 崩溃时留下的脏行会污染首个用例。 */
async function cleanOwnerRows(): Promise<void> {
  await db.prepare(
    "DELETE FROM pi_rule_run WHERE rule_id IN (SELECT id FROM pi_rule WHERE owner_user_id IN (?, ?))",
  ).bind(OWNER, OTHER).run();
  await db.prepare(
    "DELETE FROM pi_rule_run WHERE rule_id NOT IN (SELECT id FROM pi_rule)",
  ).run();
  for (const table of [
    "pi_fact_review", "pi_action_log", "pi_pending_action",
    "pi_rule", "pi_fact", "pi_note", "pi_note_project", "pi_task", "pi_session", "pi_usage_daily",
  ]) {
    await db.prepare(`DELETE FROM ${table} WHERE owner_user_id IN (?, ?)`)
      .bind(OWNER, OTHER).run();
  }
}

beforeAll(async () => {
  // FTS 派生索引由 manage-cli 的重建脚本在运行时建（见 CREATE_PI_FTS_INDEX_SQL 注释），
  // 测试库没有它，`ftsReady` 会按设计返回 false 让检索空集。这里按生产同一条 SQL 逐语句建出。
  // 该常量是多语句串（触发器体内含分号），按「行首的 CREATE / INSERT」切分逐条执行。
  for (const statement of CREATE_PI_FTS_INDEX_SQL.split(/\n(?=CREATE |INSERT INTO )/)) {
    const trimmed = statement.trim();
    if (trimmed !== "") await db.prepare(trimmed).run();
  }
});
beforeAll(cleanOwnerRows);
afterEach(cleanOwnerRows);

describe("pi sessions over the real D1", () => {
  it("建 → 列表 → 取 → 物理删（行消失）", async () => {
    const created = await createPiSessionHandler(db, OWNER, {title: "测试会话"}, null);
    expect(created.title).toBe("测试会话");
    expect((await listPiSessionsHandler(db, OWNER)).entries).toHaveLength(1);

    const got = await getPiSessionHandler(db, OWNER, created.id);
    expect(got.id).toBe(created.id);

    expect(await deletePiSessionHandler(db, OWNER, created.id)).toEqual({deleted: true});
    expect((await listPiSessionsHandler(db, OWNER)).entries).toHaveLength(0);
    const row = await db.prepare("SELECT id FROM pi_session WHERE id = ?").bind(created.id).first();
    expect(row).toBeNull();
  });
});

describe("pi facts over the real D1", () => {
  it("建 → 列表 → FTS 检索命中（真 FTS5）", async () => {
    const fact = await createPiFactHandler(db, OWNER, {content: "黄芪补气", category: "herb"});
    expect(fact.status).toBe("active");
    expect((await listPiFactsHandler(db, OWNER, {})).entries).toHaveLength(1);

    const found = await searchPiFactsHandler(db, OWNER, "黄芪");
    expect(found.current).toHaveLength(1);
    expect(found.current[0]?.content).toBe("黄芪补气");
  });

  it("纠错：旧行转 historical、新行 active，跨账号读 404", async () => {
    const old = await createPiFactHandler(db, OWNER, {content: "黄芪性温"});
    const fresh = await correctPiFactHandler(db, OWNER, {factId: old.id, content: "黄芪性微温"});
    expect(fresh.content).toBe("黄芪性微温");
    expect(fresh.status).toBe("active");

    const oldAfter = await getPiFactHandler(db, OWNER, old.id);
    expect(oldAfter.status).toBe("historical");
    expect(oldAfter.supersededBy).toBe(fresh.id);

    await expectPiError(() => getPiFactHandler(db, OTHER, old.id), PI_ERRORS.notFound, 404);
  });

  it("评审：创建 → keep_both 处理 → 重复处理 409", async () => {
    const a = await createPiFactHandler(db, OWNER, {content: "党参补气"});
    const b = await createPiFactHandler(db, OWNER, {content: "黄芪补气"});
    const review = await submitPiFactReviewHandler(db, OWNER, {
      factId: a.id, otherId: b.id, relationship: "refines",
    }) as PiFactReview;
    expect(review).toMatchObject({factId: a.id, otherId: b.id, relationship: "refines"});

    expect(await submitPiFactReviewHandler(db, OWNER, {reviewId: review.id, action: "keep_both"}))
      .toEqual({resolved: true});
    await expectPiError(
      () => submitPiFactReviewHandler(db, OWNER, {reviewId: review.id, action: "keep_both"}),
      PI_ERRORS.reviewResolved, 409,
    );
  });

  it("软删后列表与检索都看不到", async () => {
    const fact = await createPiFactHandler(db, OWNER, {content: "当归补血"});
    expect(await deletePiFactHandler(db, OWNER, fact.id)).toEqual({deleted: true});
    expect((await listPiFactsHandler(db, OWNER, {})).entries).toHaveLength(0);
    const found = await searchPiFactsHandler(db, OWNER, "当归");
    expect(found.current).toHaveLength(0);
  });
});

describe("pi notes over the real D1", () => {
  it("建 → 追加正文 → FTS 检索 → 物理删（行消失）", async () => {
    const note = await createPiNoteHandler(db, OWNER, {title: "药性笔记", content: "黄芪"});
    expect(note.content).toBe("黄芪");

    const appended = await updatePiNoteHandler(db, OWNER, note.id, {content: "补气", updateNote: "追加正文"});
    expect(appended.content).toBe("黄芪\n补气");

    const found = await searchPiNotesHandler(db, OWNER, "补气");
    expect(found.entries).toHaveLength(1);

    expect(await deletePiNoteHandler(db, OWNER, note.id)).toEqual({deleted: true});
    await expectPiError(() => getPiNoteHandler(db, OWNER, note.id), PI_ERRORS.notFound, 404);
    const row = await db.prepare("SELECT id FROM pi_note WHERE id = ?").bind(note.id).first();
    expect(row).toBeNull();
  });

  it("建 → 整段覆盖（非追加）→ FTS 只命中新词 → 物理删", async () => {
    const note = await createPiNoteHandler(db, OWNER, {title: "覆盖笔记", content: "旧正文黄芪"});
    const overwritten = await overwritePiNoteHandler(db, OWNER, note.id, {
      content: "新正文当归",
      mode: "overwrite",
    });
    // 覆盖而不是追加：旧正文不残留。
    expect(overwritten.content).toBe("新正文当归");
    expect(overwritten.content).not.toContain("黄芪");

    const newHit = await searchPiNotesHandler(db, OWNER, "当归");
    expect(newHit.entries.some((entry) => entry.id === note.id)).toBe(true);
    const oldHit = await searchPiNotesHandler(db, OWNER, "黄芪");
    expect(oldHit.entries.some((entry) => entry.id === note.id)).toBe(false);

    // 空串允许（清空正文）。
    const cleared = await overwritePiNoteHandler(db, OWNER, note.id, {
      content: "",
      mode: "overwrite",
    });
    expect(cleared.content).toBe("");

    await expectPiError(
      () => overwritePiNoteHandler(db, OWNER, "0000000000x", {content: "x", mode: "overwrite"}),
      PI_ERRORS.notFound,
      404,
    );
    // 超限判新值长度（N6）：整段超上限 → 400。
    await expectPiError(
      () => overwritePiNoteHandler(db, OWNER, note.id, {content: "x".repeat(PI_NOTE_CONTENT_MAX + 1), mode: "overwrite"}),
      PI_ERRORS.invalidInput,
      400,
    );
    // owner 隔离：别的账号不能覆盖本账号笔记。
    await expectPiError(
      () => overwritePiNoteHandler(db, OTHER, note.id, {content: "越权", mode: "overwrite"}),
      PI_ERRORS.notFound,
      404,
    );
    expect(await deletePiNoteHandler(db, OWNER, note.id)).toEqual({deleted: true});
  });
});

describe("pi projects over the real D1", () => {
  it("建 → 改四态 status → 列表 → 删项目后笔记保留但取消归类", async () => {
    const project = await createPiProjectHandler(db, OWNER, {name: "本草项目", description: "记录"});
    expect(project.status).toBe("active");
    expect((await getPiProjectHandler(db, OWNER, project.id)).name).toBe("本草项目");

    const updated = await updatePiProjectHandler(db, OWNER, project.id, {status: "paused"});
    expect(updated.status).toBe("paused");

    const note = await createPiNoteHandler(db, OWNER, {
      title: "归属笔记", content: "正文", projectKey: project.id,
    });
    expect((await getPiNoteHandler(db, OWNER, note.id)).projectKey).toBe(project.id);
    expect((await listPiProjectsHandler(db, OWNER)).entries.some((p) => p.id === project.id)).toBe(true);

    // 另一个账号下、引用同名 project id 的笔记：删项目不应动它的归类。
    const otherNote = await createPiNoteHandler(db, OTHER, {
      title: "他人笔记", content: "正文", projectKey: project.id,
    });
    await expectPiError(() => getPiProjectHandler(db, OTHER, project.id), PI_ERRORS.notFound, 404);

    expect(await deletePiProjectHandler(db, OWNER, project.id)).toEqual({deleted: true});
    await expectPiError(() => getPiProjectHandler(db, OWNER, project.id), PI_ERRORS.notFound, 404);
    // 本账号笔记保留，只取消归类；另一个账号不受影响。
    expect((await getPiNoteHandler(db, OWNER, note.id)).projectKey).toBe("");
    expect((await getPiNoteHandler(db, OTHER, otherNote.id)).projectKey).toBe(project.id);
    expect(await deletePiNoteHandler(db, OWNER, note.id)).toEqual({deleted: true});
    expect(await deletePiNoteHandler(db, OTHER, otherNote.id)).toEqual({deleted: true});
  });
});

describe("pi tasks over the real D1", () => {
  it("建 → 完成 → 重复完成不覆盖 completed_at", async () => {
    // ADR-0094：create schema 要求 startAt / dueAt 必填。
    const task = await createPiTaskHandler(db, OWNER, {
      title: "整理药方",
      priority: "medium",
      startAt: "2026-11-22 00:00:00",
      dueAt: "2026-11-23 23:59:59",
    });
    expect(task.status).toBe("todo");

    const done = await completePiTaskHandler(db, OWNER, task.id);
    expect(done.status).toBe("done");
    expect(done.completedAt).not.toBeNull();

    const again = await completePiTaskHandler(db, OWNER, task.id);
    expect(again.completedAt).toBe(done.completedAt);
  });
});

describe("pi rules + pending actions over the real D1", () => {
  it("建规则（next_run_at 落库）→ 提议更新 → 确认 → 规则/审计/用量三处可见", async () => {
    const rule = await createPiRuleHandler(db, OWNER, {
      name: "每日摘要", kind: "reminder", message: "早报",
      scheduleSpec: "daily:09:00", timezone: "Asia/Shanghai",
    });
    expect(rule.enabled).toBe(true);
    expect(rule.nextRunAt).not.toBeNull();

    const fields = {
      name: "每日摘要", kind: "reminder" as const, message: "早报",
      scheduleSpec: "daily:09:00", timezone: "Asia/Shanghai", enabled: true,
    };
    const pending = await proposeRuleChange(db, OWNER, randomShortUUID(), {
      tool: PI_RULE_ACTION_TOOL,
      targetId: rule.id,
      proposal: {
        op: "update",
        fields: {...fields, message: "早报 v2"},
        expected: {...fields, updatedAt: rule.updatedAt},
      },
      preview: "改提示语",
    });
    expect(pending.status).toBe("pending");

    const confirmed = await confirmPiPendingActionHandler(db, OWNER, pending.id);
    expect(confirmed.replayed).toBe(false);

    const updatedRule = await getPiRuleHandler(db, OWNER, rule.id);
    expect(updatedRule.message).toBe("早报 v2");

    const logs = await listPiActionLogsHandler(db, {ownerUserId: OWNER});
    expect(logs.entries.length).toBeGreaterThanOrEqual(1);

    const usage = await getPiUsageHandler(db, OWNER);
    expect(usage.today.toolCalls).toBeGreaterThanOrEqual(1);
  });

  it("提议 → 取消 → 重复取消回放首次结果", async () => {
    const rule = await createPiRuleHandler(db, OWNER, {
      name: "定时提醒", kind: "reminder", scheduleSpec: "every:60",
    });
    const fields = {
      name: "定时提醒", kind: "reminder" as const, message: "",
      scheduleSpec: "every:60", timezone: "Asia/Shanghai", enabled: true,
    };
    const pending = await proposeRuleChange(db, OWNER, randomShortUUID(), {
      tool: PI_RULE_ACTION_TOOL,
      targetId: rule.id,
      proposal: {
        op: "delete",
        fields: null,
        expected: {...fields, updatedAt: rule.updatedAt},
      },
    });
    expect(pending.status).toBe("pending");

    const cancelled = await cancelPiPendingActionHandler(db, OWNER, pending.id);
    expect(cancelled.replayed).toBe(false);
    const again = await cancelPiPendingActionHandler(db, OWNER, pending.id);
    expect(again.replayed).toBe(true);
  });

  it("非法 status 查询按 400 拒（不再静默回落 pending）", async () => {
    await expectPiError(
      () => listPiPendingActionsHandler(db, OWNER, {status: "bogus"}),
      PI_ERRORS.invalidInput, 400,
    );
  });

  it("改规则重算 next_run_at；非法 spec 400", async () => {
    const rule = await createPiRuleHandler(db, OWNER, {
      name: "每 30 分钟", scheduleSpec: "every:30",
    });
    expect(rule.nextRunAt).not.toBeNull();

    const renamed = await updatePiRuleHandler(db, OWNER, rule.id, {name: "改名"});
    expect(renamed.name).toBe("改名");
    expect(renamed.nextRunAt).not.toBeNull();

    await expectPiError(
      () => createPiRuleHandler(db, OWNER, {name: "坏 spec", scheduleSpec: "weekly:???"}),
      PI_ERRORS.invalidInput, 400,
    );
  });
});
