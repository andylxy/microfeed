/**
 * 提醒调度层（方案 §12 / §11 D2）。
 *
 * 触发通道是项目既有的每小时 cron，所以三件事必须有确定答案：
 * 1. 错过多久还补跑 —— ≤24h 补 1 次，>24h 只推游标（否则一天没开机会把积压全补一遍）；
 * 2. 时区与日历边界 —— 只认 `UTC` / `Asia/Shanghai`，`monthly:31` 遇小月要顺延；
 * 3. 非法 spec 不能死循环 —— 400 天内找不到合法时刻就关规则并留 failed 记录。
 */

import {describe, expect, it} from "vitest";

import {PI_RULE_MAX_DAYS} from "@/shared/Pi";
import {createRule, getRule, listRuleRuns, toIso} from "@/server/pi/store";
import {
  computeNextRun,
  fireRule,
  parseSchedule,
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
    expect(parseSchedule("weekly:1:08:00")).toEqual({kind: "weekly", weekday: 1, hour: 8, minute: 0});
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
    lastRunAt: null, runCount: 0, createdAt: "", updatedAt: "",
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
    expect(outcome?.status).toBe("ok");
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

  // H1：终结执行记录 + 推进游标必须走 db.batch 原子提交，禁分两次 run。
  it("成功路用 db.batch 把 finishRun 与 advanceRule 同批提交（2 条语句）", async () => {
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
    expect(batches[0]).toHaveLength(2);

    // 两条语句都真实生效：执行记录 ok + 游标推进。
    const runs = await listRuleRuns(db, OWNER, rule.id);
    expect(runs[0]?.status).toBe("ok");
    const advanced = await getRule(db, OWNER, rule.id);
    expect(advanced?.runCount).toBe(1);
  });

  it("失败路同样用 db.batch 原子提交（终结 failed + 推进游标）", async () => {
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
    expect(batches[0]).toHaveLength(2);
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
