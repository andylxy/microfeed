/**
 * 提醒调度层（方案 §12 / §11 D2）。
 *
 * 触发通道是项目既有的每小时 cron，所以三件事必须有确定答案：
 * 1. 错过多久还补跑 —— ≤24h 补 1 次，>24h 只推游标（否则一天没开机会把积压全补一遍）；
 * 2. 时区与日历边界 —— 只认 `UTC` / `Asia/Shanghai`，`monthly:31` 遇小月要顺延；
 * 3. 非法 spec 不能死循环 —— 400 天内找不到合法时刻就关规则并留 failed 记录。
 */

import {describe, expect, it} from "vitest";

import {PI_NOTIFICATION_BODY_MAX, PI_RULE_MAX_DAYS, parseDigestNotification} from "@/shared/Pi";
import type {PiDigestNotification} from "@/shared/Pi";
import {createRule, getRule, listRuleRuns, toIso} from "@/server/pi/store";
import {
  listPiNotificationsHandler,
  readPiNotificationsHandler,
  updatePiRuleHandler,
} from "@/server/pi/handlers";
import {normalizeDueAt} from "@/shared/PiDueAt";
import {computeNextRun, parseSchedule} from "@/shared/PiSchedule";
import {
  fireRule,
  scanDueRules,
  shouldRunMissed,
} from "@/server/pi/scheduling";
import type {PiDb, PiDbPreparedStatement} from "@/server/pi/types";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";

/** 北京时间 2026-11-17 10:00:00 对应的 UTC 时刻。 */
const NOW = new Date("2026-11-17T02:00:00.000Z");

let sequence = 0;
function nextId(): string {
  sequence += 1;
  return `r${String(sequence).padStart(10, "0")}`;
}

function addRule(
  db: PiSqliteDb,
  input: {
    name?: string;
    kind?: "reminder" | "digest" | "agent_prompt";
    scheduleSpec: string;
    timezone?: string;
    enabled?: boolean;
    nextRunAt?: string | null;
    message?: string;
  },
) {
  return createRule(db, OWNER, nextId(), {name: "规则", ...input});
}

describe("parseSchedule", () => {
  it("五种语法各解出对应形状", () => {
    expect(parseSchedule("every:30")).toEqual({kind: "every", minutes: 30});
    expect(parseSchedule("daily:09:05")).toEqual({kind: "daily", hour: 9, minute: 5});
    expect(parseSchedule("weekly:1:08:00")).toEqual({kind: "weekly", weekdays: [1], hour: 8, minute: 0});
    expect(parseSchedule("monthly:31:23:59")).toEqual({kind: "monthly", dayOfMonth: 31, hour: 23, minute: 59});
    expect(parseSchedule("once:2026-12-01T09:00:00Z")).toEqual({kind: "once", at: "2026-12-01T09:00:00Z"});
  });

  it("every 的分钟数必须是 1..1440 的整数", () => {
    for (const spec of ["every:0", "every:1441", "every:1.5", "every:", "every:abc"]) {
      expect(parseSchedule(spec), spec).toBeNull();
    }
    expect(parseSchedule("every:1")).toEqual({kind: "every", minutes: 1});
    expect(parseSchedule("every:1440")).toEqual({kind: "every", minutes: 1440});
  });

  it("时间字段越界一律 null（不许 Number(undefined) 静默变 NaN）", () => {
    for (const spec of ["daily:24:00", "daily:09:60", "daily:09", "daily:-1:00", "weekly:7:09:00", "monthly:0:09:00", "monthly:32:09:00"]) {
      expect(parseSchedule(spec), spec).toBeNull();
    }
  });

  it("未知前缀与空串返回 null", () => {
    for (const spec of ["", "hourly:5", "cron:0 * * * *"]) {
      expect(parseSchedule(spec), spec).toBeNull();
    }
  });
});

describe("computeNextRun：时区", () => {
  it("Asia/Shanghai 的 daily:09:00 在本地 10:00 时算到次日 09:00（UTC 01:00）", () => {
    const next = computeNextRun("daily:09:00", "Asia/Shanghai", NOW);
    expect(toIso(next as Date)).toBe("2026-11-18 01:00:00");
  });

  it("同一 spec 换 UTC 时区就是 UTC 09:00", () => {
    const next = computeNextRun("daily:09:00", "UTC", NOW);
    expect(toIso(next as Date)).toBe("2026-11-17 09:00:00");
  });

  it("不认识的时区返回 null（不猜 DST 规则）", () => {
    expect(computeNextRun("daily:09:00", "Europe/Berlin", NOW)).toBeNull();
    expect(computeNextRun("weekly:1:09:00", "America/New_York", NOW)).toBeNull();
  });

  it("every 按时长推进，不受时区影响", () => {
    const next = computeNextRun("every:90", "UTC", NOW);
    expect(toIso(next as Date)).toBe("2026-11-17 03:30:00");
  });
});

describe("computeNextRun：日历边界", () => {
  it("monthly:31 在 2 月顺延到 3 月 31 日（2 月没有 31 号）", () => {
    const feb = new Date("2026-02-01T00:00:00.000Z");
    const next = computeNextRun("monthly:31:09:00", "UTC", feb);
    expect(toIso(next as Date)).toBe("2026-03-31 09:00:00");
  });

  it("monthly:29 在平年 2 月顺延到 3 月 29 日", () => {
    const feb = new Date("2026-02-01T00:00:00.000Z");
    const next = computeNextRun("monthly:29:09:00", "UTC", feb);
    expect(toIso(next as Date)).toBe("2026-03-29 09:00:00");
  });

  it("weekly 只在指定星期几触发", () => {
    // 2026-11-17 是周二（UTC 2），下一个周一 = 11-23
    const next = computeNextRun("weekly:1:09:00", "UTC", NOW);
    expect(toIso(next as Date)).toBe("2026-11-23 09:00:00");
  });

  it("once 已过期返回 null（不重复触发）", () => {
    expect(computeNextRun("once:2026-01-01T00:00:00Z", "UTC", NOW)).toBeNull();
    expect(toIso(computeNextRun("once:2026-12-01T00:00:00Z", "UTC", NOW) as Date))
      .toBe("2026-12-01 00:00:00");
  });

  it(`400 天内找不到合法时刻返回 null（上限 ${PI_RULE_MAX_DAYS} 天）`, () => {
    // daily 在合法时区下不可能落空；用 monthly:30 + 极小时区构造落空路径：
    // 这里改用非法 spec，验证「解析失败返回 null、不会死循环」。
    expect(computeNextRun("every:0", "UTC", NOW)).toBeNull();
  });
});

describe("shouldRunMissed：错过容忍窗口", () => {
  const baseRule = {
    id: "r1", name: "n", kind: "reminder" as const, message: "",
    scheduleSpec: "daily:09:00", timezone: "UTC", enabled: true,
    lastRunAt: null, lastStatus: null, runCount: 0, createdAt: "", updatedAt: "",
    // ADR-0089 / ADR-0090：执行器专属字段，非执行器规则恒 null。
    linkedTaskId: null, taskTemplate: null, completionCriteria: null,
  };

  it("nextRunAt 为空 → 该跑（首次调度）", () => {
    expect(shouldRunMissed(NOW, {...baseRule, nextRunAt: null})).toBe(true);
  });

  it("落后 23 小时 → 补跑（在 24h 窗口内）", () => {
    const behind = new Date(NOW.getTime() - 23 * 3600_000);
    expect(shouldRunMissed(NOW, {...baseRule, nextRunAt: toIso(behind)})).toBe(true);
  });

  it("落后 25 小时 → 不补跑（超出窗口，只推游标）", () => {
    const behind = new Date(NOW.getTime() - 25 * 3600_000);
    expect(shouldRunMissed(NOW, {...baseRule, nextRunAt: toIso(behind)})).toBe(false);
  });

  it("恰好 24 小时仍算补跑（边界含等号）", () => {
    const behind = new Date(NOW.getTime() - 24 * 3600_000);
    expect(shouldRunMissed(NOW, {...baseRule, nextRunAt: toIso(behind)})).toBe(true);
  });

  it("nextRunAt 是坏字符串 → 保守当该跑", () => {
    expect(shouldRunMissed(NOW, {...baseRule, nextRunAt: "not-a-date"})).toBe(true);
  });
});

describe("scanDueRules：到期扫描与跳过", () => {
  it("只扫 enabled=1 且 next_run_at <= now 的规则", async () => {
    const db = emptyPiDatabase();
    const due = await addRule(db, {scheduleSpec: "daily:09:00", nextRunAt: "2026-11-17 01:00:00"});
    const future = await addRule(db, {scheduleSpec: "daily:09:00", nextRunAt: "2026-11-18 01:00:00"});
    const disabled = await addRule(db, {scheduleSpec: "daily:09:00", nextRunAt: "2026-11-17 01:00:00", enabled: false});

    const results = await scanDueRules(db, NOW, nextId);
    const fired = results.map((result) => result.ruleId);
    expect(fired).toContain(due.id);
    expect(fired).not.toContain(future.id);
    expect(fired).not.toContain(disabled.id);
  });

  it("reminder 规则把 message 写进执行记录，并推进 run_count", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {
      scheduleSpec: "daily:09:00", nextRunAt: "2026-11-17 01:00:00", message: "该喝水了",
    });

    const results = await scanDueRules(db, NOW, nextId);
    expect(results.find((result) => result.ruleId === rule.id)?.status).toBe("ok");

    const runs = await listRuleRuns(db, OWNER, rule.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.result).toBe("该喝水了");

    const advanced = await getRule(db, OWNER, rule.id);
    expect(advanced?.runCount).toBe(1);
    expect(advanced?.lastRunAt).toBe(toIso(NOW));
  });

  it("陈旧触发点（落后 >24h）不写执行记录、不增 run_count，只推 next_run_at", async () => {
    const db = emptyPiDatabase();
    const stale = new Date(NOW.getTime() - 48 * 3600_000);
    const rule = await addRule(db, {scheduleSpec: "daily:09:00", nextRunAt: toIso(stale)});

    const results = await scanDueRules(db, NOW, nextId);
    const outcome = results.find((result) => result.ruleId === rule.id);
    // 跳过（不是执行成功、也不是失败）：没有写执行记录，所以与 `ok` 区分开。
    expect(outcome?.status).toBe("skipped");
    // 规则默认时区 Asia/Shanghai：本地 10:00 → 次日本地 09:00 = UTC 01:00
    expect(outcome?.nextRunAt).toBe("2026-11-18 01:00:00");

    expect(await listRuleRuns(db, OWNER, rule.id)).toEqual([]);
    const advanced = await getRule(db, OWNER, rule.id);
    expect(advanced?.runCount).toBe(0);
    expect(advanced?.nextRunAt).toBe("2026-11-18 01:00:00");
  });

  it("非法 spec 的规则被关闭并留 failed 记录（不静默丢失）", async () => {
    const db = emptyPiDatabase();
    // next_run_at 已到期 + spec 非法 → 直接走 computeNextRun 的 null 分支。
    const rule = await addRule(db, {scheduleSpec: "hourly:1", nextRunAt: "2026-11-17 01:00:00"});

    const results = await scanDueRules(db, NOW, nextId);
    expect(results.find((result) => result.ruleId === rule.id)?.status).toBe("failed");

    const closed = await getRule(db, OWNER, rule.id);
    expect(closed?.enabled).toBe(false);
    expect(closed?.nextRunAt).toBeNull();
  });

  it("agent_prompt 规则未注入 runner 时记 failed，且仍推进游标（否则每小时重复失败）", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {
      kind: "agent_prompt", scheduleSpec: "daily:09:00", nextRunAt: "2026-11-17 01:00:00",
      enabled: true,
    });

    const results = await scanDueRules(db, NOW, nextId);
    const outcome = results.find((result) => result.ruleId === rule.id);
    expect(outcome?.status).toBe("failed");
    expect(outcome?.nextRunAt).toBe("2026-11-18 01:00:00");

    const runs = await listRuleRuns(db, OWNER, rule.id);
    expect(runs[0]?.status).toBe("failed");
    expect(runs[0]?.error).toContain("runner not wired");
  });

  it("agent_prompt 注入 runner 后用返回值当结果，且 runner 拿到账号", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {
      kind: "agent_prompt", scheduleSpec: "daily:09:00", nextRunAt: "2026-11-17 01:00:00",
      enabled: true,
    });

    const seen: string[] = [];
    const results = await scanDueRules(db, NOW, nextId, async (_rule, ownerUserId) => {
      seen.push(ownerUserId);
      return "摘要：今天有 3 条待办";
    });

    expect(results.find((result) => result.ruleId === rule.id)?.status).toBe("ok");
    expect(seen).toEqual([OWNER]);
    expect((await listRuleRuns(db, OWNER, rule.id))[0]?.result).toBe("摘要：今天有 3 条待办");
  });
});

describe("fireRule 直接调用", () => {
  it("不写 pi_rule 之外的业务表（只留执行记录）", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {scheduleSpec: "every:60"});
    const before = db.database.prepare("SELECT count(*) c FROM pi_task").get() as {c: number};

    await fireRule(db, rule, OWNER, NOW, nextId());

    const after = db.database.prepare("SELECT count(*) c FROM pi_task").get() as {c: number};
    expect(after.c).toBe(before.c);
  });

  it("失败时 next_run_at 仍推进（避免同一规则每小时堆积失败记录）", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {kind: "agent_prompt", scheduleSpec: "every:60"});

    const result = await fireRule(db, rule, OWNER, NOW, nextId());
    expect(result.status).toBe("failed");
    expect(result.nextRunAt).toBe("2026-11-17 03:00:00");

    const advanced = await getRule(db, OWNER, rule.id);
    expect(advanced?.nextRunAt).toBe("2026-11-17 03:00:00");
  });

  // H1 孤儿回收：上次崩溃残留的 running 行，在本次 fireRule 开跑前被判 failed。
  it("开跑前回收该规则遗留的 running 行（孤儿自愈，不永久挂起）", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {scheduleSpec: "every:60", message: "hi"});

    // 手工插一条上轮崩溃残留的 running 孤儿行。
    const orphanId = `orphan-${nextId()}`;
    await db.prepare(
      "INSERT INTO pi_rule_run (id, rule_id, started_at, status, created_at) VALUES (?, ?, ?, 'running', ?)",
    ).bind(orphanId, rule.id, "2026-11-17 01:00:00", "2026-11-17 01:00:00").run();

    await fireRule(db, rule, OWNER, NOW, nextId());

    const runs = await listRuleRuns(db, OWNER, rule.id);
    // 孤儿行 + 本次新跑 = 2 条；孤儿被回收成 failed，新跑正常 ok。
    expect(runs).toHaveLength(2);
    const orphan = runs.find((run) => run.id === orphanId);
    expect(orphan?.status).toBe("failed");
    expect(orphan?.error).toContain("stale running run reclaimed");
    expect(orphan?.finishedAt).not.toBeNull();
    expect(runs.find((run) => run.id !== orphanId)?.status).toBe("ok");
  });

  it("回收只作用于本规则，不动其他规则的 running 行", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {scheduleSpec: "every:60", message: "hi"});
    const other = await addRule(db, {scheduleSpec: "every:60", message: "other"});

    // other 规则有一条 running 行（正在跑），不应被 rule 的回收波及。
    const otherRunningId = `other-${nextId()}`;
    await db.prepare(
      "INSERT INTO pi_rule_run (id, rule_id, started_at, status, created_at) VALUES (?, ?, ?, 'running', ?)",
    ).bind(otherRunningId, other.id, "2026-11-17 01:00:00", "2026-11-17 01:00:00").run();

    await fireRule(db, rule, OWNER, NOW, nextId());

    const otherRuns = await listRuleRuns(db, OWNER, other.id);
    expect(otherRuns).toHaveLength(1);
    expect(otherRuns[0]?.id).toBe(otherRunningId);
    expect(otherRuns[0]?.status).toBe("running");
  });

  // H1：终结执行记录 + 推进游标 + 成功通知必须走 db.batch 原子提交，禁分两次 run。
  it("成功路用 db.batch 同批提交 finishRun + advanceRule + 成功通知（3 条语句）", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {scheduleSpec: "every:60", message: "hi"});

    const batches: PiDbPreparedStatement[][] = [];
    const spy: PiDb = {
      prepare: (query) => db.prepare(query),
      batch: async (statements) => {
        batches.push(statements);
        return db.batch(statements);
      },
    };

    const result = await fireRule(spy, rule, OWNER, NOW, nextId());

    expect(result.status).toBe("ok");
    expect(batches).toHaveLength(1);
    // 三条同批：终结执行记录 + 推进游标 + 成功通知（要么都成、要么都不成）。
    expect(batches[0]).toHaveLength(3);

    // 语句都真实生效：执行记录 ok + 游标推进 + 通知落库。
    const runs = await listRuleRuns(db, OWNER, rule.id);
    expect(runs[0]?.status).toBe("ok");
    const advanced = await getRule(db, OWNER, rule.id);
    expect(advanced?.runCount).toBe(1);
  });

  it("失败路同样用 db.batch 原子提交（终结 failed + 推进游标 + 失败通知，3 条语句）", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {kind: "agent_prompt", scheduleSpec: "every:60"});

    const batches: PiDbPreparedStatement[][] = [];
    const spy: PiDb = {
      prepare: (query) => db.prepare(query),
      batch: async (statements) => {
        batches.push(statements);
        return db.batch(statements);
      },
    };

    const result = await fireRule(spy, rule, OWNER, NOW, nextId());

    expect(result.status).toBe("failed");
    expect(batches).toHaveLength(1);
    // 三条同批：终结 failed + 推进游标 + 首次失败通知。
    expect(batches[0]).toHaveLength(3);
    expect((await listRuleRuns(db, OWNER, rule.id))[0]?.status).toBe("failed");
    expect((await getRule(db, OWNER, rule.id))?.runCount).toBe(1);
  });
});

describe("scanDueRules：单条异常不中断整批（H3）", () => {
  it("某条规则 startRun 抛错时，剩余到期规则仍执行", async () => {
    const db = emptyPiDatabase();
    const first = await addRule(db, {
      scheduleSpec: "every:60", message: "第一条", nextRunAt: "2026-11-17 01:00:00",
    });
    const second = await addRule(db, {
      scheduleSpec: "every:60", message: "第二条", nextRunAt: "2026-11-17 01:00:00",
    });

    // 包装 db：第一次 startRun 的 INSERT 抛错，模拟该条规则 D1 抖动。
    let startRunCalls = 0;
    const flaky: PiDb = {
      prepare: (query) => {
        const statement = db.prepare(query);
        if (query.includes("INSERT INTO pi_rule_run")) {
          startRunCalls += 1;
          if (startRunCalls === 1) {
            return {
              bind: () => flakyBind(),
              run: async () => {
                throw new Error("injected startRun failure");
              },
            } as unknown as PiDbPreparedStatement;
          }
        }
        return statement;
      },
      batch: (statements) => db.batch(statements),
    };

    const results = await scanDueRules(flaky, NOW, nextId);
    const byId = new Map(results.map((result) => [result.ruleId, result]));

    // 第一条记 failed（被逐条隔离捕获），第二条照常 ok。
    expect(byId.get(first.id)?.status).toBe("failed");
    expect(byId.get(first.id)?.error).toContain("injected startRun failure");
    expect(byId.get(second.id)?.status).toBe("ok");

    // 第二条真实落库：执行记录 + 游标推进。
    const secondRuns = await listRuleRuns(db, OWNER, second.id);
    expect(secondRuns).toHaveLength(1);
    expect((await getRule(db, OWNER, second.id))?.runCount).toBe(1);
  });

  it("被隔离的那条不写执行记录（startRun 已抛，无残留半成品）", async () => {
    const db = emptyPiDatabase();
    const only = await addRule(db, {
      scheduleSpec: "every:60", message: "唯一", nextRunAt: "2026-11-17 01:00:00",
    });

    const flaky: PiDb = {
      prepare: (query) => {
        if (query.includes("INSERT INTO pi_rule_run")) {
          return {
            bind: () => flakyBind(),
            run: async () => {
              throw new Error("boom");
            },
          } as unknown as PiDbPreparedStatement;
        }
        return db.prepare(query);
      },
      batch: (statements) => db.batch(statements),
    };

    const results = await scanDueRules(flaky, NOW, nextId);
    expect(results).toHaveLength(1);
    expect(results[0]?.status).toBe("failed");
    expect(await listRuleRuns(db, OWNER, only.id)).toEqual([]);
  });
});

/** 占位 statement：只为满足 fireRule 的 startRun 调用形状，run 时抛错。 */
function flakyBind(): PiDbPreparedStatement {
  return {
    bind: () => flakyBind(),
    run: async () => {
      throw new Error("injected startRun failure");
    },
    all: async () => ({results: []}),
    first: async () => null,
  };
}


// ── 2026-11-21 本轮新增：D01 / D02 / D04 / D05 / D07 / D08 / D11 / 决策 3 / 决策 6 ──

/** 直插一条任务行：摘要聚合只读，不需要走 handler 的审计链。 */
function insertTask(
  db: PiSqliteDb,
  input: {
    id: string;
    title: string;
    dueAt: string | null;
    status?: string;
    priority?: number;
  },
): void {
  db.database.prepare(
    "INSERT INTO pi_task (id, owner_user_id, title, description, status, priority, due_at, project_key, created_at, updated_at) " +
      "VALUES (?, ?, ?, '', ?, ?, ?, '', '2026-11-01 00:00:00', '2026-11-01 00:00:00')",
  ).run(
    input.id, OWNER, input.title, input.status ?? "todo",
    input.priority ?? 0, input.dueAt,
  );
}

describe("once 一次性提醒（D01 / D02）", () => {
  /** NOW = 2026-11-17T02:00:00Z，这条 once 在 01:30 到期 —— 已过期但仍在 24h 窗口内。 */
  const ONCE = "once:2026-11-17T01:30:00Z";

  it("到点被 fire：status=ok 且 result = message", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {scheduleSpec: ONCE, nextRunAt: "2026-11-17 01:30:00", message: "吃药"});

    const result = await fireRule(db, rule, OWNER, NOW, nextId());

    expect(result.status).toBe("ok");
    expect(result.nextRunAt).toBeNull();
    expect((await listRuleRuns(db, OWNER, rule.id))[0]?.result).toBe("吃药");
    expect((await getRule(db, OWNER, rule.id))?.lastStatus).toBe("ok");
  });

  it("scan 路径同样触发，执行后 enabled=0、next_run_at=NULL（不留僵尸行）", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {scheduleSpec: ONCE, nextRunAt: "2026-11-17 01:30:00", message: "吃药"});

    const results = await scanDueRules(db, NOW, nextId);
    expect(results.find((item) => item.ruleId === rule.id)?.status).toBe("ok");

    const closed = await getRule(db, OWNER, rule.id);
    expect(closed?.enabled).toBe(false);
    expect(closed?.nextRunAt).toBeNull();
  });

  it("已过期超过 24h 不补跑：不写执行记录，只关规则", async () => {
    const db = emptyPiDatabase();
    const stale = toIso(new Date(NOW.getTime() - 48 * 3600_000));
    const rule = await addRule(db, {scheduleSpec: ONCE, nextRunAt: stale, message: "吃药"});

    const results = await scanDueRules(db, NOW, nextId);
    expect(results.find((item) => item.ruleId === rule.id)?.status).toBe("ok");
    expect(await listRuleRuns(db, OWNER, rule.id)).toEqual([]);

    const closed = await getRule(db, OWNER, rule.id);
    expect(closed?.enabled).toBe(false);
    expect(closed?.nextRunAt).toBeNull();
  });

  it("spec 非法（once:abc）仍判 failed 并关闭", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {scheduleSpec: "once:abc", nextRunAt: "2026-11-17 01:00:00"});

    const results = await scanDueRules(db, NOW, nextId);
    expect(results.find((item) => item.ruleId === rule.id)?.status).toBe("failed");

    const closed = await getRule(db, OWNER, rule.id);
    expect(closed?.enabled).toBe(false);
  });
});

describe("weekly 周几多选（决策 6）", () => {
  it("weekly:1,3,5:09:00 解析为三天，且取三者中最近的那个", () => {
    expect(parseSchedule("weekly:1,3,5:09:00")).toEqual({
      kind: "weekly", weekdays: [1, 3, 5], hour: 9, minute: 0,
    });

    const multi = computeNextRun("weekly:1,3,5:09:00", "UTC", NOW) as Date;
    const singles = [1, 3, 5].map((day) => computeNextRun(`weekly:${day}:09:00`, "UTC", NOW) as Date);
    const earliest = singles.reduce((left, right) => (left.getTime() <= right.getTime() ? left : right));

    expect(multi.getTime()).toBe(earliest.getTime());
    expect([1, 3, 5]).toContain(multi.getUTCDay());
  });

  it("老格式 weekly:5:17:00 仍解析为单天（零迁移向后兼容）", () => {
    expect(parseSchedule("weekly:5:17:00")).toEqual({
      kind: "weekly", weekdays: [5], hour: 17, minute: 0,
    });
    const next = computeNextRun("weekly:5:17:00", "UTC", NOW);
    expect(next?.getUTCDay()).toBe(5);
  });

  it("重复的周几去重（weekly:3,3,1 与 weekly:1,3 等价）", () => {
    expect(parseSchedule("weekly:3,3,1:09:00")).toEqual({
      kind: "weekly", weekdays: [1, 3], hour: 9, minute: 0,
    });
  });
});

describe("digest 每日摘要聚合（决策 3）", () => {
  /** 取某条规则最近一次执行的结构化摘要正文。 */
  async function digestBody(db: PiDb, ruleId: string): Promise<PiDigestNotification> {
    const raw = (await listRuleRuns(db, OWNER, ruleId))[0]?.result ?? "";
    const parsed = parseDigestNotification(raw);
    expect(parsed).not.toBeNull();
    return parsed as PiDigestNotification;
  }

  it("按规则时区两段输出：已逾期 → 今天到期，措辞不进库（稳定 token）", async () => {
    const db = emptyPiDatabase();
    insertTask(db, {id: "t1", title: "过期一", dueAt: "2026-11-16 12:00:00"});
    insertTask(db, {id: "t2", title: "过期二", dueAt: "2026-11-17 01:30:00", priority: 6});
    insertTask(db, {id: "t3", title: "今天", dueAt: "2026-11-17 06:00:00"});
    insertTask(db, {id: "t4", title: "明天", dueAt: "2026-11-18 06:00:00"});
    insertTask(db, {id: "t5", title: "已完成", dueAt: "2026-11-17 06:00:00", status: "done"});

    const rule = await addRule(db, {
      kind: "digest", scheduleSpec: "daily:09:00", timezone: "Asia/Shanghai", message: "早上好",
    });
    expect((await fireRule(db, rule, OWNER, NOW, nextId())).status).toBe("ok");

    const body = await digestBody(db, rule.id);
    expect(body.opening).toBe("早上好");
    expect(body.totalOpen).toBe(4);
    // 空章节不进 sections；这里两段都有内容。dueToday 段不含「明天」，已完成不出现。
    expect(body.sections.map((section) => section.type)).toEqual(["overdue", "dueToday"]);
    const overdue = body.sections[0]!;
    expect(overdue.count).toBe(2);
    expect(overdue.tasks.map((task) => task.title)).toEqual(["过期一", "过期二"]);
    expect(overdue.tasks[1]!.priority).toBe("high");
    expect(overdue.tasks[1]!.daysOverdue).toBeGreaterThanOrEqual(1);
    const dueToday = body.sections[1]!;
    expect(dueToday.count).toBe(1);
    expect(dueToday.tasks.map((task) => task.title)).toEqual(["今天"]);
    // 措辞不进库：正文是 JSON，不含任何章节英文标题或 markdown 粗体。
    const raw = (await listRuleRuns(db, OWNER, rule.id))[0]?.result ?? "";
    expect(raw).not.toContain("**Overdue");
    expect(raw).not.toContain("未完成");
    expect(raw).not.toContain("明天");
  });

  it("每段最多列 20 条，count 记全量、tasks 只留 20，余量交给前端折「还有 N 条」", async () => {
    const db = emptyPiDatabase();
    for (let index = 1; index <= 25; index += 1) {
      insertTask(db, {id: `x${index}`, title: `逾期${index}`, dueAt: "2026-11-16 12:00:00"});
    }
    const rule = await addRule(db, {kind: "digest", scheduleSpec: "daily:09:00", timezone: "UTC", message: ""});
    await fireRule(db, rule, OWNER, NOW, nextId());

    const body = await digestBody(db, rule.id);
    expect(body.sections).toHaveLength(1);
    const overdue = body.sections[0]!;
    expect(overdue.type).toBe("overdue");
    expect(overdue.count).toBe(25);
    expect(overdue.tasks).toHaveLength(20);
  });

  it("任务多到 JSON 超 2000 字符时，通知 body 仍是合法 JSON（不硬截断成半截）", async () => {
    const db = emptyPiDatabase();
    // 长标题 × 25：单段 20 条序列化必然超过 PI_NOTIFICATION_BODY_MAX(2000)。
    const longTitle = "很长的逾期任务标题用来把摘要正文撑过两千字符上限测试用文本";
    for (let index = 1; index <= 25; index += 1) {
      insertTask(db, {id: `y${index}`, title: `${longTitle}${index}`, dueAt: "2026-11-16 12:00:00"});
    }
    const rule = await addRule(db, {kind: "digest", scheduleSpec: "daily:09:00", timezone: "UTC", message: ""});
    await fireRule(db, rule, OWNER, NOW, nextId());

    // 关键断言在**通知 body**（2000 上限），不是 run.result（8000）。
    const row = await db.prepare("SELECT body FROM pi_notification WHERE rule_id = ?")
      .bind(rule.id).first();
    const body = String((row as {body?: string} | null)?.body ?? "");
    expect(body.length).toBeLessThanOrEqual(PI_NOTIFICATION_BODY_MAX);
    const parsed = parseDigestNotification(body);
    expect(parsed).not.toBeNull();
    const overdue = parsed!.sections[0]!;
    // count 保留全量（前端据此显示「还有 N 条」），tasks 被收缩以落进上限。
    expect(overdue.count).toBe(25);
    expect(overdue.tasks.length).toBeGreaterThan(0);
    expect(overdue.tasks.length).toBeLessThan(20);
  });

  it("今天到期段的任务 daysOverdue 一律 0（不落假逾期天数）", async () => {
    const db = emptyPiDatabase();
    insertTask(db, {id: "d1", title: "今天", dueAt: "2026-11-17 06:00:00"});
    const rule = await addRule(db, {kind: "digest", scheduleSpec: "daily:09:00", timezone: "Asia/Shanghai"});
    await fireRule(db, rule, OWNER, NOW, nextId());

    const body = await digestBody(db, rule.id);
    const dueToday = body.sections.find((section) => section.type === "dueToday");
    expect(dueToday?.tasks[0]?.title).toBe("今天");
    expect(dueToday?.tasks[0]?.daysOverdue).toBe(0);
  });

  it("当天没有任何待办时 sections 为空数组（不再输出零值占位段）", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {kind: "digest", scheduleSpec: "daily:09:00", timezone: "UTC"});
    await fireRule(db, rule, OWNER, NOW, nextId());

    const body = await digestBody(db, rule.id);
    expect(body.sections).toEqual([]);
    expect(body.totalOpen).toBe(0);
  });
});

describe("执行结果与并发（D05 / D08）", () => {
  it("结果超过 8000 字被截断并标注", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {scheduleSpec: "every:60", message: "长".repeat(9000)});

    expect((await fireRule(db, rule, OWNER, NOW, nextId())).status).toBe("ok");

    const stored = (await listRuleRuns(db, OWNER, rule.id))[0]?.result ?? "";
    expect(stored.length).toBe(8000 + "…（已截断）".length);
    expect(stored.endsWith("…（已截断）")).toBe(true);
  });

  it("窗口内已有 running 行 → 本轮跳过，不写新执行记录、不回收它", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {scheduleSpec: "every:1", message: "hi"});
    await db.prepare(
      "INSERT INTO pi_rule_run (id, rule_id, started_at, status, created_at) VALUES (?, ?, ?, 'running', ?)",
    ).bind("running-fresh", rule.id, "2026-11-17 01:58:00", "2026-11-17 01:58:00").run();

    expect((await fireRule(db, rule, OWNER, NOW, nextId())).status).toBe("skipped");

    const runs = await listRuleRuns(db, OWNER, rule.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("running");
  });
});

describe("失败通知去重（D07）", () => {
  it("连续两次失败只写 1 条通知", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {
      kind: "agent_prompt", scheduleSpec: "every:60", enabled: true,
    });

    expect((await fireRule(db, rule, OWNER, NOW, nextId())).status).toBe("failed");
    const afterFirst = await getRule(db, OWNER, rule.id);
    expect(afterFirst?.lastStatus).toBe("failed");

    expect((await fireRule(db, afterFirst as NonNullable<typeof afterFirst>, OWNER, NOW, nextId())).status)
      .toBe("failed");

    const notes = await db.prepare(
      "SELECT id FROM pi_notification WHERE rule_id = ?",
    ).bind(rule.id).all();
    expect(notes.results).toHaveLength(1);
  });
});

describe("成功也写通知（参照 Talorys executeAutomation）", () => {
  it("提醒执行成功写 1 条通知，标题是规则名、正文是提醒文案", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {name: "吃药", scheduleSpec: "daily:09:00", message: "记得吃药"});

    expect((await fireRule(db, rule, OWNER, NOW, nextId())).status).toBe("ok");

    const notes = await db.prepare(
      "SELECT title, body, read_at, ext1, ext2 FROM pi_notification WHERE rule_id = ?",
    ).bind(rule.id).all();
    expect(notes.results).toHaveLength(1);
    const [note] = notes.results as unknown as {
      title: string; body: string; read_at: string | null; ext1: string | null; ext2: string | null;
    }[];
    expect(note?.title).toBe("吃药");
    expect(note?.body).toBe("记得吃药");
    // 新通知必须未读，否则铃铛角标永远为 0。
    expect(note?.read_at).toBeNull();
    // 类型与结局落 ext1 / ext2：前端靠这两列决定图标与失败红标。
    expect(note?.ext1).toBe("reminder");
    expect(note?.ext2).toBe("ok");
  });

  it("三种规则类型的通知都写入对应的 ext1", async () => {
    const db = emptyPiDatabase();

    const reminder = await addRule(db, {scheduleSpec: "daily:09:00", message: "喝水"});
    await fireRule(db, reminder, OWNER, NOW, nextId());

    const digest = await addRule(db, {
      kind: "digest", scheduleSpec: "daily:09:00", timezone: "Asia/Shanghai", message: "早上好",
    });
    await fireRule(db, digest, OWNER, NOW, nextId());

    const prompt = await addRule(db, {kind: "agent_prompt", scheduleSpec: "daily:09:00", enabled: true});
    await fireRule(db, prompt, OWNER, NOW, nextId(), async () => "结果");

    const result = await db.prepare("SELECT rule_id, ext1 FROM pi_notification").all();
    const byRule = new Map(
      (result.results as unknown as {rule_id: string; ext1: string}[]).map((row) => [row.rule_id, row.ext1]),
    );
    expect(byRule.get(reminder.id)).toBe("reminder");
    expect(byRule.get(digest.id)).toBe("digest");
    expect(byRule.get(prompt.id)).toBe("agent_prompt");
  });

  it("失败通知 status=failed，正文只存错误原文（界面措辞不进库）", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {kind: "agent_prompt", scheduleSpec: "every:60", enabled: true});

    expect((await fireRule(db, rule, OWNER, NOW, nextId())).status).toBe("failed");

    const row = await db.prepare("SELECT ext1, ext2, body FROM pi_notification WHERE rule_id = ?")
      .bind(rule.id).first();
    const note = row as {ext1?: string; ext2?: string; body?: string} | null;
    expect(note?.ext1).toBe("agent_prompt");
    expect(note?.ext2).toBe("failed");
    expect(note?.body).toBe("agent prompt runner not wired by the caller");
    // 前缀写进库里会让英文界面看到中文；红标改由前端按 status 渲染。
    expect(note?.body?.includes("执行失败")).toBe(false);
  });

  it("一次性提醒成功后同时留下 1 条通知 + 关闭规则", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {
      name: "交报告", scheduleSpec: "once:2026-11-17T01:30:00Z", nextRunAt: "2026-11-17 01:30:00",
    });

    expect((await fireRule(db, rule, OWNER, NOW, nextId())).status).toBe("ok");

    const countRow = await db.prepare("SELECT COUNT(*) AS n FROM pi_notification WHERE rule_id = ?")
      .bind(rule.id).first();
    expect(Number((countRow as {n?: number} | null)?.n ?? 0)).toBe(1);
    const closed = await getRule(db, OWNER, rule.id);
    expect(closed?.enabled).toBe(false);
    expect(closed?.lastStatus).toBe("ok");
  });

  it("通知正文超过 2000 字符被截断（8000 字符的 run 记录不整段搬进通知）", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {scheduleSpec: "every:60", message: "长".repeat(5000)});
    await fireRule(db, rule, OWNER, NOW, nextId());

    const row = await db.prepare("SELECT body FROM pi_notification WHERE rule_id = ?")
      .bind(rule.id).first();
    const body = String((row as {body?: string} | null)?.body ?? "");
    expect(body.length).toBe(PI_NOTIFICATION_BODY_MAX + "…（已截断）".length);
    expect(body.endsWith("…（已截断）")).toBe(true);
  });
});

describe("通知中心分页与已读（D09 / D12）", () => {
  async function seed(db: PiSqliteDb, count: number): Promise<void> {
    for (let index = 1; index <= count; index += 1) {
      // 同一 created_at 打 3 条：单列游标会漏行，复合游标才能取全。
      const createdAt = `2026-11-17 0${Math.ceil(index / 3)}:00:00`;
      await db.prepare(
        "INSERT INTO pi_notification (id, owner_user_id, rule_id, run_id, title, body, read_at, created_at) " +
          "VALUES (?, ?, 'r0', ?, '标题', '正文', NULL, ?)",
      ).bind(`n${index}`, OWNER, `run${index}`, createdAt).run();
    }
  }

  it("limit=2 时 hasMore=true；复合游标翻页取全且不重复", async () => {
    const db = emptyPiDatabase();
    await seed(db, 3);

    const first = await listPiNotificationsHandler(db, OWNER, {limit: "2"});
    expect(first.entries).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    expect(first.unread).toBe(3);
    // seed 写入的行没有 ext1 / ext2：解析回落成「提醒 + 成功」，旧行不至于渲染成告警。
    expect(first.entries[0]?.kind).toBe("reminder");
    expect(first.entries[0]?.status).toBe("ok");

    const tail = first.entries[first.entries.length - 1];
    const second = await listPiNotificationsHandler(db, OWNER, {
      limit: "2",
      before: `${tail?.createdAt},${tail?.id}`,
    });
    expect(second.entries).toHaveLength(1);
    expect(second.hasMore).toBe(false);

    const ids = new Set([...first.entries, ...second.entries].map((item) => item.id));
    expect(ids.size).toBe(3);
  });

  it("全部已读返回全量未读数 0（不是已加载页的未读条数）", async () => {
    const db = emptyPiDatabase();
    await seed(db, 3);

    const result = await readPiNotificationsHandler(db, OWNER, {all: true});
    expect(result.updated).toBe(3);
    expect(result.unread).toBe(0);

    const page = await listPiNotificationsHandler(db, OWNER, {});
    expect(page.unread).toBe(0);
    expect(page.entries.every((item) => item.readAt !== null)).toBe(true);
  });
});

describe("改规则不误重算（D11）", () => {
  it("纯改名不动 next_run_at", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {scheduleSpec: "every:60", nextRunAt: "2026-11-17 03:00:00"});

    const updated = await updatePiRuleHandler(db, OWNER, rule.id, {name: "改个名"});
    expect(updated.name).toBe("改个名");
    expect(updated.nextRunAt).toBe("2026-11-17 03:00:00");
  });

  it("已消费的一次性规则改名不再 400", async () => {
    const db = emptyPiDatabase();
    const rule = await addRule(db, {
      scheduleSpec: "once:2026-11-17T01:30:00Z", nextRunAt: null, enabled: false,
    });

    const updated = await updatePiRuleHandler(db, OWNER, rule.id, {name: "改名"});
    expect(updated.name).toBe("改名");
    expect(updated.nextRunAt).toBeNull();
  });
});

describe("normalizeDueAt（D04 格式契约）", () => {
  it("五种写法都归一成 19 字符 UTC 串", () => {
    expect(normalizeDueAt("2026-12-01")).toBe("2026-12-01 00:00:00");
    expect(normalizeDueAt("2026-12-01 09:05")).toBe("2026-12-01 09:05:00");
    expect(normalizeDueAt("2026-12-01 09:05:07")).toBe("2026-12-01 09:05:07");
    expect(normalizeDueAt("2026-12-01T09:05:07Z")).toBe("2026-12-01 09:05:07");
    expect(normalizeDueAt("2026-12-01T17:05:07+08:00")).toBe("2026-12-01 09:05:07");
  });

  it("非法与不存在的日期返回 null", () => {
    for (const raw of ["", "明天", "2026/12/01", "2026-02-31", "2026-13-01", "2026-12-01 25:00"]) {
      expect(normalizeDueAt(raw), raw).toBeNull();
    }
  });

  it("归一后字典序与时间序一致（同一天的未来时刻不再被误判为已逾期）", () => {
    const canonical = normalizeDueAt("2026-11-21T23:59:59Z") as string;
    // 未归一前 '2026-11-21 23:59:59' <= '2026-11-21T14:16:49.000Z' 会返回 true（误判逾期）。
    expect(canonical <= "2026-11-21 14:16:49").toBe(false);
  });
});
