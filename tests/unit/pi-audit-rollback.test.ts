/**
 * 审计回滚的并发与守卫语义（T05）。
 *
 * 覆盖三件只有跑起来才看得见的事：
 * 1. 回滚「新增」= 硬删目标行，且必须留下一条 `flag=rollback` 的反向日志；
 * 2. 目标行在写入之后被改过 → 409，且**一行都不写**（`rolled_back_at` 保持 null）；
 * 3. 两次并发回滚同一条日志 → 只还原一次、只写一条反向日志。
 *    第 3 条是认领令牌的回归闸：旧实现用秒级 `rolled_back_at` 当令牌，同秒两次
 *    调用会互相认成对方，还原与审计各写两遍。
 */

import {describe, expect, it} from "vitest";

import {AppError} from "@/shared/errors";
import {
  listActionLogs,
  prepareActionLog,
  rollbackAction,
  snapshotRow,
} from "@/server/pi/action-log";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";
const NOW = "2026-11-17 01:00:00";

/** `AppError.message` 是翻译后的文案，断言错误种类要看 `i18nKey`。 */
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

const FACT_COLUMNS =
  "id, owner_user_id, content, category, source, status, valid_from, created_at, updated_at";

function insertFact(db: PiSqliteDb, id: string, content: string): void {
  db.database.prepare(
    `INSERT INTO pi_fact (${FACT_COLUMNS}) VALUES (?, ?, ?, 'cat', 'agent', 'active', ?, ?, ?)`,
  ).run(id, OWNER, content, NOW, NOW, NOW);
}

function factRow(db: PiSqliteDb, id: string): Record<string, unknown> | null {
  return db.database.prepare(
    "SELECT content, category, source, status, superseded_by, valid_from, valid_until " +
      "FROM pi_fact WHERE id = ?",
  ).get(id) ?? null;
}

/** 写一条「新增」审计：before=null，after=创建后的行。 */
async function logCreate(db: PiSqliteDb, id: string, targetId: string): Promise<void> {
  await prepareActionLog(db, {
    ownerUserId: OWNER,
    tool: "writeFact",
    targetTable: "pi_fact",
    targetId,
    beforeJson: null,
    afterJson: snapshotRow("pi_fact", factRow(db, targetId)),
    source: "agent",
  }, NOW, id).run();
}

/** 写一条「更新」审计：before/after 都是被改行的快照。 */
async function logUpdate(
  db: PiSqliteDb,
  id: string,
  targetId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Promise<void> {
  await prepareActionLog(db, {
    ownerUserId: OWNER,
    tool: "writeFactCorrect",
    targetTable: "pi_fact",
    targetId,
    beforeJson: snapshotRow("pi_fact", before),
    afterJson: snapshotRow("pi_fact", after),
    source: "agent",
  }, NOW, id).run();
}

describe("rollbackAction", () => {
  it("回滚「新增」硬删目标行，并留下 flag=rollback 的反向日志", async () => {
    const db = emptyPiDatabase();
    insertFact(db, "f1", "黄芪补气升阳");
    await logCreate(db, "l1", "f1");

    const result = await rollbackAction(db, OWNER, "l1");

    expect(result.replayed).toBe(false);
    expect(factRow(db, "f1")).toBeNull();
    const log = db.database.prepare(
      "SELECT rolled_back_at FROM pi_action_log WHERE id = 'l1'",
    ).get() as {rolled_back_at: string | null};
    expect(log.rolled_back_at).not.toBeNull();

    const entries = await listActionLogs(db, OWNER, {limit: 10});
    const reverse = entries.filter((entry) => entry.flag === "rollback");
    expect(reverse).toHaveLength(1);
    // before/after 互换：反向日志的 after 是原 before（null），before 是原 after。
    expect(reverse[0]?.afterJson).toBeNull();
    expect(reverse[0]?.beforeJson).not.toBeNull();
  });

  it("回滚「更新」把目标行还原成 before 快照", async () => {
    const db = emptyPiDatabase();
    db.database.prepare(
      "INSERT INTO pi_task (id, owner_user_id, title, status, priority, project_key, created_at, updated_at) " +
        "VALUES ('t1', ?, '写方案', 'open', 3, '', ?, ?)",
    ).run(OWNER, NOW, NOW);
    const before = db.database.prepare(
      "SELECT title, description, status, priority, due_at, project_key, completed_at FROM pi_task WHERE id = 't1'",
    ).get()!;
    db.database.prepare("UPDATE pi_task SET status = 'done', completed_at = ? WHERE id = 't1'").run(NOW);
    const after = db.database.prepare(
      "SELECT title, description, status, priority, due_at, project_key, completed_at FROM pi_task WHERE id = 't1'",
    ).get()!;
    await prepareActionLog(db, {
      ownerUserId: OWNER,
      tool: "writeTaskComplete",
      targetTable: "pi_task",
      targetId: "t1",
      beforeJson: snapshotRow("pi_task", before),
      afterJson: snapshotRow("pi_task", after),
      source: "agent",
    }, NOW, "l2").run();

    await rollbackAction(db, OWNER, "l2");

    const restored = db.database.prepare(
      "SELECT status, completed_at FROM pi_task WHERE id = 't1'",
    ).get()!;
    expect(restored.status).toBe("open");
    expect(restored.completed_at).toBeNull();
  });

  it("目标行在写入之后被改过 → 409，且不认领、不还原", async () => {
    const db = emptyPiDatabase();
    insertFact(db, "f3", "原始");
    await logCreate(db, "l3", "f3");
    // 模拟用户手工改了这一行：当前值不再等于 after_json。
    db.database.prepare("UPDATE pi_fact SET content = ? WHERE id = ?").run("用户改过", "f3");

    await expectPiError(() => rollbackAction(db, OWNER, "l3"), "errors.pi.actionRollbackFailed", 409);
    expect(factRow(db, "f3")).not.toBeNull();
    const log = db.database.prepare(
      "SELECT rolled_back_at FROM pi_action_log WHERE id = 'l3'",
    ).get() as {rolled_back_at: string | null};
    expect(log.rolled_back_at).toBeNull();
    expect(db.database.prepare(
      "SELECT COUNT(*) AS n FROM pi_action_log WHERE flag = 'rollback'",
    ).get()).toEqual({n: 0});
  });

  it("动两行以上的工具拒绝单行回滚原语", async () => {
    const db = emptyPiDatabase();
    insertFact(db, "f4", "会被转历史");
    const before = factRow(db, "f4")!;
    const after = {...before, status: "historical"};
    await logUpdate(db, "l4", "f4", before, after);

    await expectPiError(() => rollbackAction(db, OWNER, "l4"), "errors.pi.actionRollbackFailed", 409);
    expect(db.database.prepare(
      "SELECT COUNT(*) AS n FROM pi_action_log WHERE flag = 'rollback'",
    ).get()).toEqual({n: 0});
  });

  it("两次并发回滚同一条日志：一次生效、一次回放，反向日志只有一条", async () => {
    const db = emptyPiDatabase();
    insertFact(db, "f5", "并发目标");
    await logCreate(db, "l5", "f5");

    // 两次调用都会在 `getActionLog` 处让出，两个批次都在「未认领」的前提下构造。
    const [first, second] = await Promise.all([
      rollbackAction(db, OWNER, "l5"),
      rollbackAction(db, OWNER, "l5"),
    ]);

    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect(db.database.prepare(
      "SELECT COUNT(*) AS n FROM pi_action_log WHERE flag = 'rollback'",
    ).get()).toEqual({n: 1});
    expect(factRow(db, "f5")).toBeNull();
  });

  it("已回滚的日志再调用直接回放，不重复写库", async () => {
    const db = emptyPiDatabase();
    insertFact(db, "f6", "幂等");
    await logCreate(db, "l6", "f6");

    await rollbackAction(db, OWNER, "l6");
    const replay = await rollbackAction(db, OWNER, "l6");

    expect(replay.replayed).toBe(true);
    expect(db.database.prepare(
      "SELECT COUNT(*) AS n FROM pi_action_log WHERE flag = 'rollback'",
    ).get()).toEqual({n: 1});
  });
});
