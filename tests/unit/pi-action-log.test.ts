/**
 * 审计流水与裁剪（方案 §12 / ADR-0095）。
 *
 * 覆盖五件：
 * 1. `prepareActionLog` **只产 statement**，由写工具塞进自己的 `db.batch`
 *    —— 同批失败时不许留下「写了目标表但没有审计」的行；
 * 2. `snapshotRow` 的快照列是**子集**（不含 `updated_at`），`snapshotFullRow` 保留整行；
 * 3. flag 判定：只有 `writeFactCorrect` 产 `supersede`，其余 `normal`；
 * 4. 审计查询是**管理员全量视图**（ADR-0095 D2）：默认不按账号过滤，
 *    六维筛选（flag / source / tool / targetTable / 日期 / 关键词）+ 操作人收窄；
 * 5. keyset 分页 + `pruneActionLogs` 的 2000 条上限按账号分组。
 *
 * 回滚原语已随 ADR-0095 D1 删除，此文件不再覆盖回滚语义。
 */

import {describe, expect, it} from "vitest";

import {PI_ACTION_LOG_KEEP} from "@/shared/Pi";
import {
  listActionLogs,
  prepareActionLog,
  pruneActionLogs,
  resolveFlag,
  snapshotFullRow,
  snapshotRow,
} from "@/server/pi/action-log";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";
const OTHER = "u2";
const NOW = "2026-11-17 01:00:00";

let sequence = 0;
function nextId(): string {
  sequence += 1;
  return `a${String(sequence).padStart(10, "0")}`;
}

/** 直接写一条审计行（跳过写工具），用于查询与裁剪。 */
async function log(
  db: PiSqliteDb,
  options: {
    owner?: string;
    writtenAt?: string;
    flag?: "normal" | "supersede" | "delete" | "cross_project" | "rollback";
    source?: "agent" | "user" | "cron";
    tool?: string;
    targetTable?: string;
    targetId?: string;
    beforeJson?: string | null;
    afterJson?: string | null;
  } = {},
): Promise<string> {
  const id = nextId();
  await prepareActionLog(db, {
    ownerUserId: options.owner ?? OWNER,
    tool: options.tool ?? "writeFact",
    targetTable: options.targetTable ?? "pi_fact",
    targetId: options.targetId ?? "f1",
    beforeJson: options.beforeJson ?? null,
    afterJson: options.afterJson ?? snapshotRow("pi_fact", {content: "c"}),
    source: options.source ?? "agent",
    flag: options.flag,
  }, options.writtenAt ?? NOW, id).run();
  return id;
}

describe("snapshotRow", () => {
  it("只截白名单列，且顺序固定（便于字符串等值比对）", () => {
    const json = snapshotRow("pi_fact", {
      content: "c", category: "cat", source: "agent", status: "active",
      superseded_by: null, valid_from: "t1", valid_until: null,
      // 下面两列不在白名单里，必须被丢掉
      updated_at: "t2", owner_user_id: "u1",
    });
    expect(JSON.parse(json as string)).toEqual({
      content: "c", category: "cat", source: "agent", status: "active",
      superseded_by: null, valid_from: "t1", valid_until: null,
    });
    expect(json).not.toContain("updated_at");
    expect(json).not.toContain("owner_user_id");
  });

  it("行不存在返回 null（区分「新建」与「更新」）", () => {
    expect(snapshotRow("pi_fact", null)).toBeNull();
  });

  it("不支持的表直接抛错（白名单不接受外部传入）", () => {
    expect(() => snapshotRow("items", {id: "1"})).toThrow(/unsupported target table/u);
  });

  it("pi_rule 的比对快照不含 deleted_at（ADR-0080 删列）；整行快照保留重建所需列", () => {
    const row = {
      id: "r1", owner_user_id: "u1",
      name: "n", kind: "reminder", message: "", schedule_spec: "daily:09:00",
      timezone: "UTC", enabled: 1, next_run_at: null, run_count: 0,
      created_at: "2026-11-17 00:00:00", updated_at: "2026-11-17 00:00:00",
    };
    expect(snapshotRow("pi_rule", row)).not.toContain("deleted_at");
    const full = JSON.parse(snapshotFullRow(row) as string) as Record<string, unknown>;
    expect(full.id).toBe("r1");
    expect(full.owner_user_id).toBe("u1");
    expect(full.created_at).toBe("2026-11-17 00:00:00");
  });

  it("snapshotFullRow 对缺失行返回 null", () => {
    expect(snapshotFullRow(null)).toBeNull();
  });
});

describe("resolveFlag", () => {
  it("writeFactCorrect 产 supersede，其余 normal", () => {
    expect(resolveFlag("writeFactCorrect")).toBe("supersede");
    for (const tool of ["writeFact", "writeNote", "writeTask", "proposeRuleChange"]) {
      expect(resolveFlag(tool), tool).toBe("normal");
    }
  });
});

describe("prepareActionLog：只产 statement", () => {
  it("不执行就不落库（写工具决定何时进 batch）", async () => {
    const db = emptyPiDatabase();
    const statement = prepareActionLog(db, {
      ownerUserId: OWNER,
      tool: "writeFact",
      targetTable: "pi_fact",
      targetId: "f1",
      beforeJson: null,
      afterJson: snapshotRow("pi_fact", {content: "c"}),
      source: "agent",
    }, NOW, nextId());

    expect(await listActionLogs(db)).toEqual([]);
    await statement.run();
    expect(await listActionLogs(db)).toHaveLength(1);
  });

  it("与业务写同 batch：业务写失败时审计行一起回滚", async () => {
    const db = emptyPiDatabase();
    const auditId = nextId();

    await expect(db.batch([
      prepareActionLog(db, {
        ownerUserId: OWNER,
        tool: "writeFact",
        targetTable: "pi_fact",
        targetId: "f1",
        beforeJson: null,
        afterJson: null,
        source: "agent",
      }, NOW, auditId),
      // 故意违反 NOT NULL（pi_fact.content），整批应回滚
      db.prepare(
        "INSERT INTO pi_fact (id, owner_user_id, content, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)",
      ).bind(nextId(), OWNER, NOW, NOW),
    ])).rejects.toThrow();

    expect(await listActionLogs(db)).toEqual([]);
    expect(await db.prepare("SELECT count(*) c FROM pi_fact").first()).toEqual({c: 0});
  });

  it("guard 不成立时一行不写（先认领再落库的场景）", async () => {
    const db = emptyPiDatabase();
    const statement = prepareActionLog(db, {
      ownerUserId: OWNER,
      tool: "writeFact",
      targetTable: "pi_fact",
      targetId: "f1",
      beforeJson: null,
      afterJson: null,
      source: "user",
      flag: "normal",
    }, NOW, nextId(), {sql: "0 = 1", binds: []});

    await statement.run();
    expect(await listActionLogs(db)).toEqual([]);
  });

  it("不支持的目标表在建 statement 阶段就抛错", () => {
    const db = emptyPiDatabase();
    expect(() =>
      prepareActionLog(db, {
        ownerUserId: OWNER,
        tool: "writeFact",
        targetTable: "ext_roles",
        targetId: "1",
        beforeJson: null,
        afterJson: null,
        source: "agent",
      })
    ).toThrow(/unsupported target table/u);
  });
});

describe("listActionLogs：全量视图、六维筛选与 keyset 分页", () => {
  it("默认按 (written_at, id) 降序", async () => {
    const db = emptyPiDatabase();
    const older = await log(db, {writtenAt: "2026-11-17 00:00:00"});
    const newer = await log(db, {writtenAt: "2026-11-17 05:00:00"});

    expect((await listActionLogs(db)).map((row) => row.id)).toEqual([newer, older]);
  });

  it("默认不按账号过滤，ownerUserId 可收窄（ADR-0095 D2 全量视图）", async () => {
    const db = emptyPiDatabase();
    const mine = await log(db, {owner: OWNER});
    const theirs = await log(db, {owner: OTHER});

    expect((await listActionLogs(db)).map((row) => row.id)).toEqual([theirs, mine]);
    expect((await listActionLogs(db, {ownerUserId: OWNER})).map((row) => row.id)).toEqual([mine]);
    expect((await listActionLogs(db, {ownerUserId: OTHER})).map((row) => row.id)).toEqual([theirs]);
  });

  it("flag / source / tool / targetTable 过滤各生效", async () => {
    const db = emptyPiDatabase();
    const normal = await log(db, {flag: "normal", source: "agent", tool: "writeFact"});
    const deleted = await log(db, {
      flag: "delete", source: "user", tool: "proposeRuleChange",
      targetTable: "pi_rule", targetId: "r1",
    });

    expect((await listActionLogs(db, {flag: "delete"})).map((row) => row.id)).toEqual([deleted]);
    expect((await listActionLogs(db, {source: "agent"})).map((row) => row.id)).toEqual([normal]);
    expect((await listActionLogs(db, {tool: "proposeRuleChange"})).map((row) => row.id)).toEqual([deleted]);
    expect((await listActionLogs(db, {targetTable: "pi_rule"})).map((row) => row.id)).toEqual([deleted]);
    expect((await listActionLogs(db, {targetTable: "pi_fact"})).map((row) => row.id)).toEqual([normal]);
  });

  it("日期区间闭区间比较：十位日期补当日首末时刻", async () => {
    const db = emptyPiDatabase();
    const day1 = await log(db, {writtenAt: "2026-11-16 23:59:59"});
    const day2 = await log(db, {writtenAt: "2026-11-17 12:00:00"});
    const day3 = await log(db, {writtenAt: "2026-11-18 00:00:00"});

    expect((await listActionLogs(db, {from: "2026-11-17", to: "2026-11-17"}))
      .map((row) => row.id)).toEqual([day2]);
    expect((await listActionLogs(db, {from: "2026-11-17", to: "2026-11-18"}))
      .map((row) => row.id)).toEqual([day3, day2]);
    expect((await listActionLogs(db, {to: "2026-11-16"})).map((row) => row.id)).toEqual([day1]);
  });

  it("关键词搜 before/after 全文，也命中 target_id 等值", async () => {
    const db = emptyPiDatabase();
    const byAfter = await log(db, {
      targetId: "f1", afterJson: snapshotRow("pi_fact", {content: "喜欢喝乌龙茶"}),
    });
    const byBefore = await log(db, {
      targetId: "f2", beforeJson: snapshotRow("pi_fact", {content: "旧内容"}),
    });
    const byTargetId = await log(db, {targetId: "abc123", afterJson: null});

    expect((await listActionLogs(db, {keyword: "乌龙茶"})).map((row) => row.id)).toEqual([byAfter]);
    expect((await listActionLogs(db, {keyword: "旧内容"})).map((row) => row.id)).toEqual([byBefore]);
    expect((await listActionLogs(db, {keyword: "abc123"})).map((row) => row.id)).toEqual([byTargetId]);
    expect(await listActionLogs(db, {keyword: "不存在的词"})).toEqual([]);
  });

  it("ownerLabel 按 name → email → 原始 id 三级回落", async () => {
    const db = emptyPiDatabase();
    await db.prepare("INSERT INTO auth_user (id, name, email) VALUES (?, ?, ?)")
      .bind("named", "有名字", "named@example.com").run();
    await db.prepare("INSERT INTO auth_user (id, name, email) VALUES (?, ?, ?)")
      .bind("emailonly", "", "only@example.com").run();
    await log(db, {owner: "named"});
    await log(db, {owner: "emailonly"});
    await log(db, {owner: "ghost"});

    const labels = new Map((await listActionLogs(db)).map((row) => [row.ownerUserId, row.ownerLabel]));
    expect(labels.get("named")).toBe("有名字");
    expect(labels.get("emailonly")).toBe("only@example.com");
    expect(labels.get("ghost")).toBe("ghost");
  });

  it("分页用游标（同秒多行靠 id 兜底，不跳行不重复）", async () => {
    const db = emptyPiDatabase();
    for (let index = 0; index < 5; index += 1) {
      await log(db, {writtenAt: "2026-11-17 01:00:00"});
    }

    const firstPage = await listActionLogs(db, {limit: 2});
    expect(firstPage).toHaveLength(2);
    const cursor = firstPage[firstPage.length - 1];
    const secondPage = await listActionLogs(db, {
      limit: 2,
      cursorWrittenAt: cursor?.writtenAt as string,
      cursorId: cursor?.id as string,
    });

    const seen = [...firstPage, ...secondPage].map((row) => row.id);
    expect(new Set(seen).size).toBe(4);
  });

  it("limit 被夹到 1..200", async () => {
    const db = emptyPiDatabase();
    await log(db);
    expect(await listActionLogs(db, {limit: 0})).toHaveLength(1);
    expect(await listActionLogs(db, {limit: 9999})).toHaveLength(1);
  });
});

describe("pruneActionLogs：按账号分组保留上限", () => {
  it(`每个账号只保留最新 ${PI_ACTION_LOG_KEEP} 条`, async () => {
    const db = emptyPiDatabase();
    // 造 KEEP + 3 条（用同一秒、递增 id，裁剪按 id 降序留最新）
    for (let index = 0; index < PI_ACTION_LOG_KEEP + 3; index += 1) {
      await log(db, {writtenAt: "2026-11-17 01:00:00"});
    }
    expect(await listActionLogs(db, {limit: 200})).toHaveLength(200);

    await pruneActionLogs(db);
    const remaining = await db.prepare(
      "SELECT count(*) c FROM pi_action_log WHERE owner_user_id = ?",
    ).bind(OWNER).first() as {c: number};
    expect(remaining.c).toBe(PI_ACTION_LOG_KEEP);
  });

  it("账号之间互不影响（各自配额）", async () => {
    const db = emptyPiDatabase();
    await log(db, {owner: OTHER});
    for (let index = 0; index < PI_ACTION_LOG_KEEP + 2; index += 1) {
      await log(db, {owner: OWNER});
    }

    await pruneActionLogs(db);
    const others = await db.prepare(
      "SELECT count(*) c FROM pi_action_log WHERE owner_user_id = ?",
    ).bind(OTHER).first() as {c: number};
    expect(others.c).toBe(1);
  });

  it("传 ownerUserId 时只裁该账号", async () => {
    const db = emptyPiDatabase();
    for (let index = 0; index < PI_ACTION_LOG_KEEP + 2; index += 1) {
      await log(db, {owner: OWNER});
    }
    for (let index = 0; index < 3; index += 1) {
      await log(db, {owner: OTHER});
    }

    await pruneActionLogs(db, OTHER);
    const others = await db.prepare(
      "SELECT count(*) c FROM pi_action_log WHERE owner_user_id = ?",
    ).bind(OTHER).first() as {c: number};
    const own = await db.prepare(
      "SELECT count(*) c FROM pi_action_log WHERE owner_user_id = ?",
    ).bind(OWNER).first() as {c: number};

    expect(others.c).toBe(3);
    expect(own.c).toBe(PI_ACTION_LOG_KEEP + 2);
  });
});
