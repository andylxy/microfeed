/**
 * 规则变更的人工确认闸门（T05）。
 *
 * 覆盖工单的四条硬要求：未决互斥、版本比对、「确认 = 认领 + 写规则 + 审计 + 用量」
 * 同一批次、重复确认只回放。另外钉住两条只有跑起来才看得见的性质：
 *
 * - 并发确认同一条待确认动作时，用量只加一次（守卫让第二条 `prepareUsage` 落空）；
 * - `flag=delete` 的审计 `before_json` 是整行快照，字段齐全到能手工重建被删的规则
 *   （ADR-0080 物理删除 / ADR-0095 起没有一键回滚）。
 */

import {describe, expect, it} from "vitest";

import type {PiPendingAction, PiRuleProposal} from "@/shared/Pi";
import {
  cancelPendingAction,
  confirmPendingAction,
  expirePendingActions,
  fieldsFromRuleRow,
  proposeRuleChange,
} from "@/server/pi/pending-actions";
import {getUsageDay} from "@/server/pi/store";
import {expectPiError} from "./support/pi-errors";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";
const NOW = "2026-11-17 01:00:00";

const RULE_COLUMNS =
  "id, owner_user_id, name, kind, message, schedule_spec, timezone, enabled, next_run_at, " +
  "run_count, created_at, updated_at";

function seedRule(db: PiSqliteDb): void {
  db.database.prepare(
    `INSERT INTO pi_rule (${RULE_COLUMNS}) VALUES ('r1', ?, '每日复核', 'reminder', '看草稿', ` +
      "'daily:09:00', 'Asia/Shanghai', 1, NULL, 0, ?, ?)",
  ).run(OWNER, NOW, NOW);
}

function ruleRow(db: PiSqliteDb): Record<string, unknown> {
  return db.database.prepare(
    "SELECT name, kind, message, schedule_spec, timezone, enabled, next_run_at, created_at, updated_at " +
      "FROM pi_rule WHERE id = 'r1'",
  ).get()!;
}

function hasRuleRow(db: PiSqliteDb): boolean {
  return db.database.prepare("SELECT 1 FROM pi_rule WHERE id = 'r1'").get() !== undefined;
}

/** 提议一条 update，`expected` 默认取当前行。 */
async function proposeUpdate(
  db: PiSqliteDb,
  id: string,
  name: string,
): Promise<PiPendingAction> {
  const proposal: PiRuleProposal = {
    op: "update",
    fields: {
      name,
      kind: "reminder",
      message: "看草稿",
      scheduleSpec: "daily:09:00",
      timezone: "Asia/Shanghai",
      enabled: true,
    },
    expected: fieldsFromRuleRow(ruleRow(db)),
  };
  return proposeRuleChange(db, OWNER, id, {
    tool: "proposeRuleChange",
    targetId: "r1",
    proposal,
    preview: `改名 ${name}`,
  });
}

describe("proposeRuleChange", () => {
  it("只写 pi_pending_action，不动 pi_rule", async () => {
    const db = emptyPiDatabase();
    seedRule(db);

    const action = await proposeUpdate(db, "p1", "改名后");

    expect(action.status).toBe("pending");
    expect(ruleRow(db).name).toBe("每日复核");
  });

  it("同一目标已有未决提议 → 409 ruleConflict（判重与插入是同一条语句）", async () => {
    const db = emptyPiDatabase();
    seedRule(db);
    await proposeUpdate(db, "p1", "第一次");

    await expectPiError(
      () => proposeUpdate(db, "p2", "第二次"),
      "errors.pi.ruleConflict",
      409,
    );
  });

  it("create 之间也互斥（target_id 为 NULL 时不能各自通过）", async () => {
    const db = emptyPiDatabase();
    const create = (): PiRuleProposal => ({
      op: "create",
      fields: {
        name: "新规则",
        kind: "reminder",
        message: "",
        scheduleSpec: "every:60",
        timezone: "Asia/Shanghai",
        enabled: true,
      },
      expected: null,
    });
    await proposeRuleChange(db, OWNER, "c1", {tool: "proposeRuleChange", proposal: create()});

    await expectPiError(
      () => proposeRuleChange(db, OWNER, "c2", {tool: "proposeRuleChange", proposal: create()}),
      "errors.pi.ruleConflict",
      409,
    );
  });
});

describe("confirmPendingAction", () => {
  it("确认写入规则 + 审计 + 用量，且不重复计数", async () => {
    const db = emptyPiDatabase();
    seedRule(db);
    await proposeUpdate(db, "p1", "改名后");

    const first = await confirmPendingAction(db, OWNER, "p1");

    expect(first.replayed).toBe(false);
    expect(ruleRow(db).name).toBe("改名后");
    expect(ruleRow(db).next_run_at).not.toBeNull();
    expect(db.database.prepare(
      "SELECT COUNT(*) AS n FROM pi_action_log WHERE tool = 'proposeRuleChange'",
    ).get()).toEqual({n: 1});

    const usage = await getUsageDay(db, OWNER, new Date().toISOString().slice(0, 10));
    expect(usage?.toolCalls).toBe(1);

    const second = await confirmPendingAction(db, OWNER, "p1");
    expect(second.replayed).toBe(true);
    const afterReplay = await getUsageDay(db, OWNER, new Date().toISOString().slice(0, 10));
    expect(afterReplay?.toolCalls).toBe(1);
    expect(db.database.prepare(
      "SELECT COUNT(*) AS n FROM pi_action_log",
    ).get()).toEqual({n: 1});
  });

  it("提议之后规则被改过 → 409 pendingActionVersion，且不写规则", async () => {
    const db = emptyPiDatabase();
    seedRule(db);
    await proposeUpdate(db, "p1", "改名后");
    // 模拟有人在这期间直接改了规则。
    db.database.prepare("UPDATE pi_rule SET name = ?, updated_at = ? WHERE id = 'r1'")
      .run("别人改的", "2026-11-17 02:00:00");

    await expectPiError(
      () => confirmPendingAction(db, OWNER, "p1"),
      "errors.pi.pendingActionVersion",
      409,
    );
    expect(ruleRow(db).name).toBe("别人改的");
  });

  it("并发确认同一条动作：用量只加一次", async () => {
    const db = emptyPiDatabase();
    seedRule(db);
    await proposeUpdate(db, "p1", "改名后");

    const results = await Promise.all([
      confirmPendingAction(db, OWNER, "p1"),
      confirmPendingAction(db, OWNER, "p1"),
    ]);

    expect(results.filter((result) => !result.replayed)).toHaveLength(1);
    const usage = await getUsageDay(db, OWNER, new Date().toISOString().slice(0, 10));
    expect(usage?.toolCalls).toBe(1);
  });

  it("过期的待确认动作 → 409 pendingActionExpired，并置为 failed", async () => {
    const db = emptyPiDatabase();
    seedRule(db);
    await proposeUpdate(db, "p1", "改名后");
    db.database.prepare("UPDATE pi_pending_action SET expires_at = '2026-01-01 00:00:00' WHERE id = 'p1'").run();

    await expectPiError(
      () => confirmPendingAction(db, OWNER, "p1"),
      "errors.pi.pendingActionExpired",
      409,
    );
    expect(db.database.prepare(
      "SELECT status FROM pi_pending_action WHERE id = 'p1'",
    ).get()).toEqual({status: "failed"});
  });

  it("确认删除后行消失；那条 delete 审计的 before 是整行快照，照它能把规则重建", async () => {
    const db = emptyPiDatabase();
    seedRule(db);
    await proposeRuleChange(db, OWNER, "p1", {
      tool: "proposeRuleChange",
      targetId: "r1",
      proposal: {op: "delete", fields: null, expected: fieldsFromRuleRow(ruleRow(db))},
    });
    await confirmPendingAction(db, OWNER, "p1");
    expect(hasRuleRow(db)).toBe(false);

    const snapshot = db.database.prepare(
      "SELECT before_json FROM pi_action_log WHERE flag = 'delete'",
    ).get() as {before_json: string};
    const row = JSON.parse(snapshot.before_json) as Record<string, string | number | null>;
    const tableColumns = db.database.prepare("SELECT count(*) c FROM pragma_table_info('pi_rule')")
      .get() as {c: number};
    expect(Object.keys(row)).toHaveLength(tableColumns.c);
    expect(Object.keys(row)).toEqual(expect.arrayContaining([
      "id", "owner_user_id", "name", "kind", "message", "schedule_spec", "timezone",
      "enabled", "next_run_at", "run_count", "created_at", "updated_at",
    ]));

    // ADR-0095 D1：没有一键回滚，重建靠人照这份 JSON 补一行；这里钉住快照字段够用。
    const column = (key: string): string | number | null => {
      const value = row[key];
      if (value === undefined) throw new Error(`pi_rule 快照缺列 ${key}`);
      return value;
    };
    db.database.prepare(
      `INSERT INTO pi_rule (${RULE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      column("id"), column("owner_user_id"), column("name"), column("kind"), column("message"),
      column("schedule_spec"), column("timezone"), column("enabled"), column("next_run_at"),
      column("run_count"), column("created_at"), column("updated_at"),
    );

    expect(hasRuleRow(db)).toBe(true);
    expect(ruleRow(db).enabled).toBe(1);
    expect(ruleRow(db).name).toBe("每日复核");
  });
});

describe("cancelPendingAction / expirePendingActions", () => {
  it("取消只动 pending 行，重复取消回放首次结果", async () => {
    const db = emptyPiDatabase();
    seedRule(db);
    await proposeUpdate(db, "p1", "改名后");

    const first = await cancelPendingAction(db, OWNER, "p1");
    expect(first.action.status).toBe("cancelled");
    expect(ruleRow(db).name).toBe("每日复核");

    const second = await cancelPendingAction(db, OWNER, "p1");
    expect(second.replayed).toBe(true);
  });

  it("过期扫描把 pending 置 failed 并返回命中条数", async () => {
    const db = emptyPiDatabase();
    seedRule(db);
    await proposeUpdate(db, "p1", "改名后");
    db.database.prepare("UPDATE pi_pending_action SET expires_at = '2026-01-01 00:00:00' WHERE id = 'p1'").run();

    expect(await expirePendingActions(db, new Date())).toBe(1);
    expect(db.database.prepare(
      "SELECT status, result FROM pi_pending_action WHERE id = 'p1'",
    ).get()).toEqual({status: "failed", result: "expired"});
  });
});
