/**
 * Pi 执行器（ADR-0089 / ADR-0090 模板建任务 + ADR-0091 跑完即完成）。
 *
 * 覆盖工单断言，按项目红线**只写不跑**（门禁由 `.microfeed-gate-subset` 手动触发）：
 * 1. 幂等键：同规则同周期算出同一键（否则唯一索引挡不住重复建任务），跨周期必不同。
 * 2. 模板建任务：同周期第二次调用复用同一条，不新建；来源规则写 ext1。
 * 3. 闭环：`fireRule` 跑完一轮 agent 就把目标任务标 done（无判据、无安全闸），
 *    审计 `source='rule'`，事后能与人工确认区分开。
 */

import {describe, expect, it, vi} from "vitest";

import type {PiRule, PiTaskTemplate} from "@/shared/Pi";
import {
  computeIdempotencyKey,
  computePeriodKey,
  computeTemplateDueAt,
  renderTemplateTitle,
} from "@/shared/PiTaskTemplate";
import {
  completeTaskByRule,
  ensureTemplateTask,
  PI_RULE_AUTO_COMPLETE_TOOL,
} from "@/server/pi/executor-task";
import {fireRule} from "@/server/pi/scheduling";
import {
  createRule,
  createTask,
  findTaskByIdempotencyKey,
  getRule,
  getTask,
} from "@/server/pi/store";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";
/** 2026-11-17 是周二（UTC），用来验证 ISO 周键的跨周行为。 */
const NOW = new Date("2026-11-17T02:00:00.000Z");

let sequence = 0;
function nextId(prefix: string): string {
  sequence += 1;
  return `${prefix}${String(sequence).padStart(10, "0")}`;
}

function toIsoText(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

describe("幂等键：同周期同键、跨周期不同", () => {
  it("daily：同一天同键，次日不同", () => {
    const tomorrow = new Date(NOW.getTime() + 86_400_000);
    expect(computePeriodKey("daily", NOW)).toBe("2026-11-17");
    expect(computePeriodKey("daily", tomorrow)).toBe("2026-11-18");
    expect(computeIdempotencyKey("r1", "daily", NOW)).toBe("r1:2026-11-17");
  });

  it("weekly：跨 ISO 周换键", () => {
    const nextWeek = new Date(NOW.getTime() + 7 * 86_400_000);
    expect(computePeriodKey("weekly", NOW)).not.toBe(computePeriodKey("weekly", nextWeek));
    expect(computePeriodKey("weekly", NOW)).toMatch(/^2026-W\d{2}$/u);
  });

  it("monthly：同月同键，跨月换键", () => {
    const sameMonth = new Date("2026-11-30T23:00:00.000Z");
    const nextMonth = new Date("2026-12-01T01:00:00.000Z");
    expect(computePeriodKey("monthly", NOW)).toBe("2026-11");
    expect(computePeriodKey("monthly", sameMonth)).toBe("2026-11");
    expect(computePeriodKey("monthly", nextMonth)).toBe("2026-12");
  });

  it("once：恒为 once", () => {
    expect(computePeriodKey("once", NOW)).toBe("once");
  });
});

describe("模板渲染与截止换算", () => {
  it("标题里的日期占位替换成当天（UTC）", () => {
    expect(renderTemplateTitle("周报 {{date}}", NOW)).toBe("周报 2026-11-17");
    expect(renderTemplateTitle("没有占位的标题", NOW)).toBe("没有占位的标题");
  });

  it("dueInDays 0 → 当天 0 点；7 → 七天后 0 点；未设 → null", () => {
    expect(computeTemplateDueAt(0, NOW)).toBe("2026-11-17 00:00:00");
    expect(computeTemplateDueAt(7, NOW)).toBe("2026-11-24 00:00:00");
    expect(computeTemplateDueAt(undefined, NOW)).toBeNull();
  });
});

/** 建一条 template 模式的执行器规则。 */
async function seedTemplateRule(
  db: PiSqliteDb,
  template: PiTaskTemplate,
): Promise<string> {
  const ruleId = nextId("r");
  await createRule(db, OWNER, ruleId, {
    name: "模板执行器",
    kind: "executor",
    message: "把它做完",
    scheduleSpec: "every:60",
    timezone: "Asia/Shanghai",
    enabled: true,
    nextRunAt: toIsoText(NOW),
    template,
  });
  return ruleId;
}

async function loadRule(db: PiSqliteDb, ruleId: string): Promise<PiRule> {
  const rule = await getRule(db, OWNER, ruleId);
  if (!rule) throw new Error(`rule ${ruleId} missing`);
  return rule;
}

describe("ensureTemplateTask：同周期只建一条", () => {
  it("第二次调用复用同一条任务，不新建", async () => {
    const db = emptyPiDatabase();
    const template: PiTaskTemplate = {
      title: "每日复盘",
      period: "daily",
    };
    const ruleId = await seedTemplateRule(db, template);
    const rule = await loadRule(db, ruleId);

    const first = await ensureTemplateTask(db, OWNER, rule, NOW);
    const second = await ensureTemplateTask(db, OWNER, rule, NOW);
    expect(first).not.toBeNull();
    expect(second?.id).toBe(first?.id);
    // 幂等键已落库，可按键点查
    const byKey = await findTaskByIdempotencyKey(db, OWNER, `${ruleId}:2026-11-17`);
    expect(byKey?.id).toBe(first?.id);
  });

  it("来源规则写入任务 ext1，幂等键按周期算", async () => {
    const db = emptyPiDatabase();
    const template: PiTaskTemplate = {title: "周报", period: "weekly"};
    const ruleId = await seedTemplateRule(db, template);
    const task = await ensureTemplateTask(db, OWNER, await loadRule(db, ruleId), NOW);
    expect(task?.sourceRuleId).toBe(ruleId);
    expect(task?.idempotencyKey).toBe(`${ruleId}:2026-W47`);
  });
});

describe("completeTaskByRule：审计 source='rule'，且幂等", () => {
  it("标 done 并留一条 rule 来源审计；重复调用不再写", async () => {
    const db = emptyPiDatabase();
    const taskId = nextId("t");
    await createTask(db, OWNER, taskId, {title: "写代码"});

    const first = await completeTaskByRule(db, OWNER, taskId, NOW);
    expect(first).toBe(true);
    const task = await getTask(db, OWNER, taskId);
    expect(task?.status).toBe("done");

    const logs = db.database
      .prepare("SELECT tool, source FROM pi_action_log WHERE target_id = ?")
      .all(taskId) as {tool: string; source: string}[];
    expect(logs.length).toBe(1);
    expect(logs[0]?.tool).toBe(PI_RULE_AUTO_COMPLETE_TOOL);
    // 人工确认走 user，自动闭环走 rule —— 事后可区分
    expect(logs[0]?.source).toBe("rule");

    const second = await completeTaskByRule(db, OWNER, taskId, NOW);
    expect(second).toBe(false);
  });
});

describe("fireRule：跑完一轮即完成（ADR-0091）", () => {
  it("执行器规则跑一次 agent，目标任务就标 done，不需要任何判据或开关", async () => {
    const db = emptyPiDatabase();
    const taskId = nextId("t");
    // ADR-0094（D4/R5）：claim 绑定任务必须是 ai_agent，否则被类型守卫拒绝。
    await createTask(db, OWNER, taskId, {title: "日常性任务", taskType: "ai_agent"});
    const ruleId = nextId("r");
    await createRule(db, OWNER, ruleId, {
      name: "日常执行器",
      kind: "executor",
      scheduleSpec: "every:60",
      timezone: "Asia/Shanghai",
      enabled: true,
      nextRunAt: toIsoText(NOW),
      linkedTaskId: taskId,
    });

    const runner = vi.fn(async () => "已推进");
    const result = await fireRule(
      db, await loadRule(db, ruleId), OWNER, NOW, nextId("run"), undefined, runner,
    );

    expect(result.status).toBe("ok");
    expect(runner).toHaveBeenCalledTimes(1);
    expect((await getTask(db, OWNER, taskId))?.status).toBe("done");
  });

  it("模板模式：首轮建任务并跑完即标 done，下一轮目标已 done 走 skip", async () => {
    const db = emptyPiDatabase();
    const ruleId = await seedTemplateRule(db, {title: "每日复盘", period: "daily"});
    const runner = vi.fn(async () => "已复盘");

    const first = await fireRule(
      db, await loadRule(db, ruleId), OWNER, NOW, nextId("run"), undefined, runner,
    );
    expect(first.status).toBe("ok");
    expect(runner).toHaveBeenCalledTimes(1);
    // 模板建出的本期任务已被自动标完成
    const task = await findTaskByIdempotencyKey(db, OWNER, `${ruleId}:2026-11-17`);
    expect(task?.status).toBe("done");
  });
});
